import * as vscode from "vscode";
import * as path from "node:path";
import {
  isWebviewTypeMessage,
  type ImportExecutionProgress,
  type ImportWizardInboundMessage,
  type ImportWizardOutboundMessage,
  type ImportWizardPreviewKind,
} from "../contracts/webviews";
import type { ImportProgressDetail } from "@justybase/contracts";
import type { ConnectionManager } from "../core/connectionManager";
import { createClipboardImportSource, removeClipboardImportSource } from "../import/clipboardImportSource";
import {
  removeDroppedImportSource,
  stageDroppedImportSource,
} from "../import/droppedImportSource";
import { getOutputChannel } from "../core/queryRunnerUtils";
import type { ImportResult } from "../import/dataImporter";
import { ImportWizardService } from "../import/wizard/ImportWizardService";
import { ImportTargetCatalogService } from "../import/wizard/ImportTargetCatalogService";
import type {
  BackgroundValidationProgress,
  ImportWizardSessionOptions,
  ImportWizardState,
  ImportWizardValidationSummary,
} from "../import/wizard/ImportWizardState";
import { composeImportTargetTable } from "../import/wizard/importTargetLocation";
import { formatIdentifierForSql } from "../utils/identifierUtils";
import { presentAccessError } from "../utils/accessErrorHandling";

interface ImportWizardMessageHandlerDependencies {
  context: vscode.ExtensionContext;
  service: ImportWizardService;
  connectionManager: ConnectionManager;
  catalogService: ImportTargetCatalogService;
  postMessage: (
    message: ImportWizardOutboundMessage,
  ) => Thenable<boolean> | Promise<boolean>;
  onTargetTableChanged?: (targetTable: string) => void;
  onClose?: () => void;
}

function renderExecutionPlanDocument(state: ImportWizardState): string {
  const lines = [
    "# Advanced import plan",
    "",
    `- File: \`${state.filePath}\``,
    `- Target table: \`${state.targetTable}\``,
    `- Database kind: \`${state.databaseKind}\``,
    `- Preview rows: \`${state.previewRowCount}\``,
    `- Selected columns: \`${state.columns.filter((column) => column.included).length}\``,
    "",
    "## CREATE TABLE SQL",
    "",
    "```sql",
    state.executionPlan.createTableSql,
    "```",
    "",
  ];

  if (state.executionPlan.loadSql) {
    lines.push(
      "## Load SQL preview",
      "",
      "```sql",
      state.executionPlan.loadSql,
      "```",
      "",
    );
  } else {
    lines.push(
      "## Load SQL preview",
      "",
      "No direct load SQL preview is available for this execution mode.",
      "",
    );
  }

  if (state.warnings.length > 0) {
    lines.push("## Warnings", "");
    for (const warning of state.warnings) {
      lines.push(`- ${warning}`);
    }
    lines.push("");
  }

  if (
    state.executionPlan.nextSteps &&
    state.executionPlan.nextSteps.length > 0
  ) {
    lines.push("## Next steps", "");
    for (const nextStep of state.executionPlan.nextSteps) {
      lines.push(`1. ${nextStep}`);
    }
  }

  return lines.join("\n");
}

const DEFAULT_BACKGROUND_VALIDATION_SAMPLE_SIZE = 20000;
const MIN_BACKGROUND_VALIDATION_SAMPLE_SIZE = 100;
const MAX_BACKGROUND_VALIDATION_SAMPLE_SIZE = 50000;

/** Keep the picker limits in sync with the webview subtitle. */
const IMPORT_MAX_UPLOAD_MB = 100;
const IMPORT_MAX_CLIPBOARD_MB = 20;
const IMPORT_MAX_UPLOAD_BYTES = IMPORT_MAX_UPLOAD_MB * 1024 * 1024;
const IMPORT_MAX_CLIPBOARD_BYTES = IMPORT_MAX_CLIPBOARD_MB * 1024 * 1024;
const DROPPED_FILE_EXTENSIONS = new Set([".csv", ".txt", ".tsv", ".xlsx", ".xlsb"]);
const MAX_ACTIVE_DROPPED_UPLOADS = 4;
const MAX_DROPPED_UPLOAD_ID_LENGTH = 128;
const MAX_DROPPED_FILE_NAME_LENGTH = 255;
/** The webview sends 512 KiB chunks; allow up to 1 MiB of decoded data per message. */
const MAX_DROPPED_CHUNK_BYTES = 1024 * 1024;
const MAX_DROPPED_CHUNK_BASE64_LENGTH = Math.ceil(MAX_DROPPED_CHUNK_BYTES / 3) * 4;
const MAX_DROPPED_FILE_CHUNKS = 512;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/u;

function suggestTargetTableFromSource(sourceName: string): string {
  const baseName = path.basename(sourceName).replace(/\.[^.]+$/, "");
  const sanitized = baseName
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
  return sanitized || "IMPORTED_DATA";
}

function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export class ImportWizardMessageHandler {
  private sessionId?: string;
  private webviewReady = false;
  private connectionName?: string;
  private currentOptions?: ImportWizardSessionOptions;
  private clipboardSourceDirectory?: string;
  private isExecuting = false;
  private isTransitioning = false;
  /** Verification SELECT captured when an import succeeds. */
  private verification?: { sql: string; tableName: string };
  private lastExecutionProgress?: ImportExecutionProgress;
  private lastExecutionProgressAt = 0;
  private disposed = false;
  private awaitingSource = false;
  private readonly droppedFileUploads = new Map<string, {
    name: string;
    size: number;
    chunks: Buffer[];
    receivedBytes: number;
  }>();
  private metadataSubscriptions: vscode.Disposable[] = [];

  public constructor(
    private readonly deps: ImportWizardMessageHandlerDependencies,
  ) {}

  public async initialize(
    options: ImportWizardSessionOptions,
    fromSessionTransition = false,
  ): Promise<void> {
    if (this.isExecuting || (this.isTransitioning && !fromSessionTransition)) {
      if (options.clipboardSourceDirectory !== this.clipboardSourceDirectory) {
        await removeClipboardImportSource(options.clipboardSourceDirectory);
      }
      throw new Error("An import or source change is already in progress.");
    }

    const previousPath = this.currentOptions?.filePath;
    this.awaitingSource = false;
    this.verification = undefined;
    await this.removeDroppedSource(previousPath && previousPath !== options.filePath ? previousPath : undefined);
    if (this.sessionId) {
      this.deps.service.disposeSession(this.sessionId);
    }

    if (previousPath && previousPath !== options.filePath && this.clipboardSourceDirectory) {
      await removeClipboardImportSource(this.clipboardSourceDirectory);
      this.clipboardSourceDirectory = undefined;
    }

    this.currentOptions = { ...options };
    this.clipboardSourceDirectory = options.clipboardSourceDirectory;

    const availableConnections = await Promise.all(
      this.deps.connectionManager.getConnectionNames().map(async (name) => {
        const details = await this.deps.connectionManager.getConnection(name);
        return details ? {
          name,
          label: details.name || name,
          database: details.database,
          databaseKind: details.dbType,
        } : undefined;
      }),
    );

    const state = await this.deps.service.createSession({
      ...options,
      availableConnections: availableConnections.filter((item) => item !== undefined),
      availableDatabases: [],
      availableSchemas: [],
    });
    this.sessionId = state.id;
    this.connectionName = options.connectionName;
    this.subscribeToMetadataInvalidation();

    if (this.webviewReady) {
      await this.postState(true);
      this.startBackgroundValidation();
    }

    // A slow database must not keep the wizard on "Loading..." before it can render the preview.
    void this.loadTargetCatalog(state.id, options);
    if (!state.createTable && state.canMapExistingTableColumns) {
      void this.loadTargetColumnsForState();
    }
  }

  /**
   * Open the wizard without a source so the webview can present the
   * Spreadsheet/Clipboard picker. The session is created only after the user
   * chooses a file or clipboard text.
   */
  public async initializeSourcePicker(options: ImportWizardSessionOptions): Promise<void> {
    if (this.isExecuting || this.isTransitioning) {
      throw new Error("An import or source change is already in progress.");
    }
    this.verification = undefined;
    if (this.sessionId) {
      this.deps.service.disposeSession(this.sessionId);
      this.sessionId = undefined;
    }
    await this.removeDroppedSource(this.currentOptions?.filePath);
    if (this.clipboardSourceDirectory) {
      await removeClipboardImportSource(this.clipboardSourceDirectory);
      this.clipboardSourceDirectory = undefined;
    }
    this.currentOptions = { ...options };
    this.connectionName = options.connectionName;
    this.awaitingSource = true;
    this.droppedFileUploads.clear();
    if (this.webviewReady) {
      await this.postSourcePicker();
    }
  }

  private async postSourcePicker(): Promise<void> {
    await this.deps.postMessage({
      type: "sourcePickerReady",
      maxUploadMb: IMPORT_MAX_UPLOAD_MB,
      maxClipboardMb: IMPORT_MAX_CLIPBOARD_MB,
    });
  }

  private async loadTargetCatalog(
    sessionId: string,
    options: ImportWizardSessionOptions,
  ): Promise<void> {
    if (!options.connectionName) {
      return;
    }
    try {
      const catalog = await this.deps.catalogService.loadCatalog(
        options.connectionName,
        options.connectionDetails.database,
      );
      const state = this.deps.service.getSessionState(sessionId);
      const targetDatabase =
        state.targetLocation.database?.trim() ||
        options.connectionDetails.database?.trim();
      const schemaCatalog = targetDatabase
        ? await this.deps.catalogService.loadCatalog(
            options.connectionName,
            targetDatabase,
          )
        : { availableDatabases: catalog.availableDatabases, availableSchemas: [] };

      if (this.disposed || this.sessionId !== sessionId) {
        return;
      }
      await this.deps.service.setTargetCatalog(
        sessionId,
        catalog.availableDatabases,
        schemaCatalog.availableSchemas,
      );
      if (this.webviewReady) {
        await this.postState();
      }
    } catch (error) {
      getOutputChannel().appendLine(
        `[Import] Could not load the target catalog: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  public async handleMessage(
    rawMessage: unknown,
  ): Promise<void> {
    if (this.isExecuting || this.isTransitioning) {
      return;
    }
    try {
      if (!isWebviewTypeMessage<ImportWizardInboundMessage>(rawMessage)) {
        throw new Error("Malformed import wizard message.");
      }
      await this.dispatchMessage(rawMessage);
    } catch (error) {
      // Validation and session errors must surface in the wizard instead of
      // rejecting as an unhandled promise.
      await this.deps.postMessage({
        type: "executionFailed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async dispatchMessage(
    message: ImportWizardInboundMessage,
  ): Promise<void> {
    switch (message.type) {
      case "ready":
        this.webviewReady = true;
        if (this.awaitingSource && !this.sessionId) {
          await this.postSourcePicker();
          return;
        }
        await this.postState(true);
        this.startBackgroundValidation();
        return;
      case "setPreviewRowCount":
        await this.deps.service.setPreviewRowCount(
          this.requireSessionId(),
          Number(message.previewRowCount),
        );
        await this.postState();
        return;
      case "setSheet":
        await this.deps.service.setSheet(
          this.requireSessionId(),
          message.sheetName,
        );
        await this.postState();
        this.startBackgroundValidation();
        return;
      case "renameColumn":
        await this.deps.service.renameColumn(
          this.requireSessionId(),
          Number(message.sourceIndex),
          String(message.targetName || ""),
        );
        await this.postState();
        return;
      case "toggleColumn":
        await this.deps.service.toggleColumn(
          this.requireSessionId(),
          Number(message.sourceIndex),
          message.included,
        );
        await this.postState();
        return;
      case "reorderColumns":
        await this.deps.service.reorderColumns(
          this.requireSessionId(),
          Array.isArray(message.orderedSourceIndexes)
            ? message.orderedSourceIndexes
            : [],
        );
        await this.postState();
        return;
      case "setColumnType":
        await this.deps.service.setColumnType(
          this.requireSessionId(),
          Number(message.sourceIndex),
          String(message.selectedType || ""),
        );
        await this.postState();
        this.startBackgroundValidation();
        return;
      case "setHasHeaders":
        await this.deps.service.setHasHeaders(
          this.requireSessionId(),
          Boolean(message.hasHeaders),
        );
        await this.postState();
        this.startBackgroundValidation();
        return;
      case "setCreateTable":
        await this.deps.service.setCreateTable(
          this.requireSessionId(),
          Boolean(message.createTable),
        );
        if (!this.getState().createTable) {
          await this.loadTargetColumnsForState();
        } else {
          await this.postState();
        }
        return;
      case "setConnection":
        await this.runSessionTransition(() =>
          this.switchConnection(message.connectionName),
        );
        return;
      case "requestClipboardSource":
        await this.runSessionTransition(() => this.loadClipboardSource(message.text));
        return;
      case "requestClipboardPreview":
        await this.postClipboardPreview();
        return;
      case "requestFileSource":
        await this.runSessionTransition(() => this.loadFileSource());
        return;
      case "requestFormImport":
        await this.requestFormImport();
        return;
      case "beginDroppedFile":
        this.beginDroppedFile(message.uploadId, message.name, message.size);
        return;
      case "droppedFileChunk":
        this.appendDroppedFileChunk(message.uploadId, message.dataBase64);
        return;
      case "finishDroppedFile":
        await this.runSessionTransition(() => this.finishDroppedFile(message.uploadId));
        return;
      case "cancelDroppedFile":
        this.droppedFileUploads.delete(message.uploadId);
        return;
      case "closeWizard":
        this.deps.onClose?.();
        return;
      case "setTargetDatabase":
        await this.deps.service.setTargetDatabase(
          this.requireSessionId(),
          message.database,
        );
        await this.refreshTargetSchemas(message.database);
        await this.loadTargetColumnsForState();
        await this.postState();
        return;
      case "setTargetSchema":
        await this.deps.service.setTargetSchema(
          this.requireSessionId(),
          message.schema,
        );
        await this.loadTargetColumnsForState();
        await this.postState();
        return;
      case "setTargetTableName":
        await this.deps.service.setTargetTableName(
          this.requireSessionId(),
          String(message.tableName || ""),
        );
        await this.loadTargetColumnsForState();
        await this.postState();
        return;
      case "reloadTargetColumns":
        await this.loadTargetColumnsForState();
        return;
      case "mapColumnToTarget":
        await this.deps.service.mapColumnToTarget(
          this.requireSessionId(),
          Number(message.sourceIndex),
          message.targetName,
        );
        await this.postState();
        this.startBackgroundValidation();
        return;
      case "setInvalidRowMode":
        await this.deps.service.setInvalidRowMode(
          this.requireSessionId(),
          message.mode,
        );
        await this.postState();
        return;
      case "requestSqlPreview":
        await this.deps.service.requestSqlPreview(this.requireSessionId());
        await this.postSqlPreview();
        return;
      case "copySql":
        await this.copySqlPreview(message.kind || "create");
        return;
      case "openSqlPreview":
        await this.openSqlPreview(message.kind || "create");
        return;
      case "executeImport":
        await this.executeImport();
        return;
      case "copyImportedTableSqlAndClose":
        await this.copyImportedTableSqlAndClose();
        return;
      case "startBackgroundValidation":
        this.startBackgroundValidation(message.backgroundValidationSampleSize);
        return;
      case "cancelBackgroundValidation":
        this.deps.service.cancelBackgroundValidation(this.requireSessionId());
        return;
      default:
        return;
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.metadataSubscriptions.forEach(subscription => subscription.dispose());
    this.metadataSubscriptions = [];
    if (this.sessionId) {
      this.deps.service.disposeSession(this.sessionId);
    }
    this.sessionId = undefined;
    void removeClipboardImportSource(this.clipboardSourceDirectory);
    void this.removeDroppedSource(this.currentOptions?.filePath);
    this.clipboardSourceDirectory = undefined;
    this.droppedFileUploads.clear();
    this.awaitingSource = false;
    this.currentOptions = undefined;
  }

  /** Delete a dropped file staged in private extension storage. */
  private async removeDroppedSource(filePath: string | undefined): Promise<void> {
    const storagePath = this.deps.context.globalStorageUri?.fsPath;
    if (!storagePath) {
      return;
    }
    try {
      await removeDroppedImportSource(storagePath, filePath);
    } catch {
      // The staging file may already be gone; cleanup is best-effort.
    }
  }

  /**
   * Refresh the target catalog when cached metadata for the active connection
   * is invalidated or refreshed by another window, so target database/schema
   * pickers do not show stale objects.
   */
  private subscribeToMetadataInvalidation(): void {
    this.metadataSubscriptions.forEach(subscription => subscription.dispose());
    this.metadataSubscriptions = [];
    const metadataCache = this.deps.connectionManager.getMetadataCache?.();
    if (!metadataCache) {
      return;
    }
    const refreshIfCurrent = (connectionName?: string): void => {
      if (!this.sessionId || !this.connectionName) {
        return;
      }
      if (connectionName && connectionName !== this.connectionName) {
        return;
      }
      void this.refreshTargetCatalog();
    };
    const invalidate = metadataCache.onDidInvalidate?.(refreshIfCurrent);
    const external = metadataCache.onDidExternalRefresh?.(name => refreshIfCurrent(name));
    if (invalidate) this.metadataSubscriptions.push(invalidate);
    if (external) this.metadataSubscriptions.push(external);
  }

  private async refreshTargetCatalog(): Promise<void> {
    try {
      const state = this.getState();
      await this.refreshTargetSchemas(state.targetLocation.database);
      if (!this.getState().createTable) {
        await this.loadTargetColumnsForState();
      }
      await this.postState();
    } catch {
      // The session may have been disposed between the event and the refresh.
    }
  }

  private async switchConnection(connectionName: string): Promise<void> {
    const currentOptions = this.currentOptions;
    if (!currentOptions || !connectionName || connectionName === this.connectionName) {
      return;
    }
    const connectionDetails = await this.deps.connectionManager.getConnectionDetailsForImport(
      undefined,
      connectionName,
    );
    if (!connectionDetails) {
      throw new Error(`Connection "${connectionName}" is unavailable.`);
    }
    const currentState = this.getState();
    await this.initialize({
      ...currentOptions,
      connectionName,
      connectionDetails,
      sheetName: currentState.sheetName,
      targetTable: currentState.targetLocation.tableName,
      hasHeaders: currentState.hasHeaders,
      createTable: currentState.createTable,
    }, true);
  }

  private async runSessionTransition(action: () => Promise<void>): Promise<void> {
    if (this.isExecuting || this.isTransitioning) {
      return;
    }
    this.isTransitioning = true;
    try {
      await this.deps.postMessage({ type: "sessionTransitionStarted" });
      await action();
    } finally {
      this.isTransitioning = false;
      await this.deps.postMessage({ type: "sessionTransitionFinished" });
    }
  }

  private async loadClipboardSource(textOverride?: string): Promise<void> {
    const currentOptions = this.currentOptions;
    if (!currentOptions) {
      return;
    }
    let sourceDirectory: string | undefined;
    try {
      const text = textOverride ?? await vscode.env.clipboard.readText();
      if (!text.trim()) {
        throw new Error("The clipboard is empty. Copy tabular data first.");
      }
      if (Buffer.byteLength(text, "utf8") > IMPORT_MAX_CLIPBOARD_BYTES) {
        throw new Error(`Clipboard data is larger than the ${IMPORT_MAX_CLIPBOARD_MB} MB limit.`);
      }
      const source = await createClipboardImportSource(
        this.deps.context.globalStorageUri.fsPath,
        text,
      );
      sourceDirectory = source.directoryPath;
      await this.initialize({
        ...currentOptions,
        filePath: source.filePath,
        sourceKind: "clipboard",
        sourceName: "Clipboard",
        clipboardSourceDirectory: source.directoryPath,
        targetTable: this.currentSessionTable().trim() || "CLIPBOARD_IMPORT",
        hasHeaders: true,
      }, true);
    } catch (error) {
      await removeClipboardImportSource(sourceDirectory);
      vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  private async loadFileSource(): Promise<void> {
    const currentOptions = this.currentOptions;
    if (!currentOptions) {
      return;
    }
    const [uri] = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      filters: { "Tabular data": ["csv", "txt", "tsv", "xlsx", "xlsb"] },
      title: "Choose import source",
    }) || [];
    if (!uri) {
      return;
    }
    await this.initializeFileSource(uri.fsPath, path.basename(uri.fsPath));
  }

  private async initializeFileSource(filePath: string, sourceName: string): Promise<void> {
    const currentOptions = this.currentOptions;
    if (!currentOptions) {
      return;
    }
    await this.initialize({
      ...currentOptions,
      filePath,
      sourceKind: "file",
      sourceName,
      clipboardSourceDirectory: undefined,
      targetTable: this.currentSessionTable().trim() || suggestTargetTableFromSource(sourceName),
      hasHeaders: undefined,
    }, true);
  }

  private currentSessionTable(): string {
    return this.sessionId ? this.getState().targetTable : this.currentOptions?.targetTable ?? "";
  }

  private async postClipboardPreview(): Promise<void> {
    try {
      const text = await vscode.env.clipboard.readText();
      await this.deps.postMessage({ type: "clipboardText", text });
    } catch (error) {
      await this.deps.postMessage({
        type: "executionFailed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async requestFormImport(): Promise<void> {
    this.deps.onClose?.();
    await vscode.commands.executeCommand("netezza.importData", { mode: "form" });
  }

  private beginDroppedFile(uploadId: unknown, name: unknown, size: unknown): void {
    if (
      typeof uploadId !== "string"
      || uploadId.length === 0
      || uploadId.length > MAX_DROPPED_UPLOAD_ID_LENGTH
      || typeof name !== "string"
      || name.length === 0
      || name.length > MAX_DROPPED_FILE_NAME_LENGTH
      || name.includes("\u0000")
    ) {
      throw new Error("The dropped file is empty or invalid.");
    }
    if (name !== path.basename(name) || name.includes("/") || name.includes("\\")) {
      throw new Error("The dropped file name is invalid.");
    }
    const extension = path.extname(name).toLowerCase();
    if (!DROPPED_FILE_EXTENSIONS.has(extension)) {
      throw new Error("Choose an .xlsx, .xlsb, .csv, .txt, or .tsv file.");
    }
    if (typeof size !== "number" || !Number.isFinite(size) || size <= 0 || !Number.isInteger(size)) {
      throw new Error("The dropped file is empty or invalid.");
    }
    if (size > IMPORT_MAX_UPLOAD_BYTES) {
      throw new Error(`File is larger than the ${formatMegabytes(IMPORT_MAX_UPLOAD_BYTES)} import limit.`);
    }
    if (!this.droppedFileUploads.has(uploadId) && this.droppedFileUploads.size >= MAX_ACTIVE_DROPPED_UPLOADS) {
      throw new Error("Too many simultaneous file uploads.");
    }
    this.droppedFileUploads.set(uploadId, {
      name,
      size,
      chunks: [],
      receivedBytes: 0,
    });
  }

  private appendDroppedFileChunk(uploadId: unknown, dataBase64: unknown): void {
    if (typeof uploadId !== "string") {
      throw new Error("The dropped file upload is no longer active.");
    }
    const upload = this.droppedFileUploads.get(uploadId);
    if (!upload) {
      throw new Error("The dropped file upload is no longer active.");
    }
    if (typeof dataBase64 !== "string") {
      this.droppedFileUploads.delete(uploadId);
      throw new Error("Invalid dropped file chunk.");
    }
    if (dataBase64.length === 0) {
      return;
    }
    if (
      dataBase64.length > MAX_DROPPED_CHUNK_BASE64_LENGTH
      || dataBase64.length % 4 !== 0
      || !BASE64_PATTERN.test(dataBase64)
    ) {
      this.droppedFileUploads.delete(uploadId);
      throw new Error("Invalid or oversized dropped file chunk.");
    }
    const padding = dataBase64.endsWith("==") ? 2 : dataBase64.endsWith("=") ? 1 : 0;
    const declaredChunkBytes = (dataBase64.length / 4) * 3 - padding;
    if (declaredChunkBytes > MAX_DROPPED_CHUNK_BYTES || upload.receivedBytes + declaredChunkBytes > upload.size) {
      this.droppedFileUploads.delete(uploadId);
      throw new Error("The dropped file exceeded its declared size.");
    }
    const chunk = Buffer.from(dataBase64, "base64");
    if (chunk.length !== declaredChunkBytes) {
      this.droppedFileUploads.delete(uploadId);
      throw new Error("Invalid dropped file chunk.");
    }
    if (upload.chunks.length >= MAX_DROPPED_FILE_CHUNKS) {
      this.droppedFileUploads.delete(uploadId);
      throw new Error("The dropped file exceeded the maximum number of chunks.");
    }
    upload.chunks.push(chunk);
    upload.receivedBytes += chunk.length;
    if (upload.receivedBytes > upload.size) {
      this.droppedFileUploads.delete(uploadId);
      throw new Error("The dropped file exceeded its declared size.");
    }
  }

  private async finishDroppedFile(uploadId: unknown): Promise<void> {
    if (typeof uploadId !== "string") {
      throw new Error("The dropped file upload is no longer active.");
    }
    const upload = this.droppedFileUploads.get(uploadId);
    if (!upload) {
      throw new Error("The dropped file upload is no longer active.");
    }
    this.droppedFileUploads.delete(uploadId);
    if (upload.receivedBytes !== upload.size) {
      throw new Error("The dropped file was not transferred completely.");
    }
    const filePath = await stageDroppedImportSource(
      this.deps.context.globalStorageUri.fsPath,
      upload.name,
      Buffer.concat(upload.chunks, upload.size),
    );
    await this.initializeFileSource(filePath, upload.name);
  }

  private getBackgroundValidationSettings(): {
    enabled: boolean;
    sampleSize: number;
  } {
    const config = vscode.workspace.getConfiguration("justybase");
    const configuredSize = config.get<number>(
      "importWizard.backgroundValidationSampleSize",
      DEFAULT_BACKGROUND_VALIDATION_SAMPLE_SIZE,
    );
    const sampleSize = Number.isFinite(configuredSize)
      ? Math.min(
        MAX_BACKGROUND_VALIDATION_SAMPLE_SIZE,
        Math.max(MIN_BACKGROUND_VALIDATION_SAMPLE_SIZE, Math.trunc(configuredSize)),
      )
      : DEFAULT_BACKGROUND_VALIDATION_SAMPLE_SIZE;

    return {
      enabled: config.get<boolean>(
        "importWizard.backgroundValidationEnabled",
        true,
      ) !== false,
      sampleSize,
    };
  }

  private startBackgroundValidation(sampleSizeOverride?: number): void {
    const sessionId = this.sessionId;
    if (!sessionId) {
      return;
    }

    const { enabled, sampleSize } = this.getBackgroundValidationSettings();
    if (!enabled) {
      return;
    }

    const hasOverride = typeof sampleSizeOverride === "number" && Number.isFinite(sampleSizeOverride) && sampleSizeOverride > 0;
    const effectiveSampleSize = hasOverride
      ? Math.min(MAX_BACKGROUND_VALIDATION_SAMPLE_SIZE, Math.max(MIN_BACKGROUND_VALIDATION_SAMPLE_SIZE, Math.trunc(sampleSizeOverride)))
      : sampleSize;

    this.deps.service.startBackgroundValidation(
      sessionId,
      effectiveSampleSize,
      (
        progress: BackgroundValidationProgress,
        summary?: ImportWizardValidationSummary,
      ) => {
        void this.deps.postMessage({
          type: "backgroundValidationProgress",
          progress,
          summary,
        });
      },
    );
  }

  private requireSessionId(): string {
    if (!this.sessionId) {
      throw new Error("Import wizard session is not initialized.");
    }
    return this.sessionId;
  }

  private getState(): ImportWizardState {
    return this.deps.service.getSessionState(this.requireSessionId());
  }

  private async refreshTargetSchemas(database?: string): Promise<void> {
    if (!this.connectionName) {
      return;
    }

    const catalog = await this.deps.catalogService.loadCatalog(
      this.connectionName,
      database,
    );
    await this.deps.service.updateAvailableSchemas(
      this.requireSessionId(),
      catalog.availableSchemas,
    );
  }

  /**
   * Load catalog columns for the current existing-table target and feed the
   * session. A result for a table that changed while the lookup ran is
   * ignored by the session's target-table guard.
   */
  private async loadTargetColumnsForState(): Promise<void> {
    const sessionId = this.sessionId;
    const connectionName = this.connectionName;
    if (!sessionId || !connectionName || this.disposed) {
      return;
    }

    const state = this.getState();
    if (
      state.createTable
      || !state.canMapExistingTableColumns
      || !state.targetLocation.tableName.trim()
    ) {
      return;
    }

    const targetTable = state.targetTable;
    await this.deps.service.beginTargetColumnLoad(sessionId, targetTable);
    if (this.webviewReady) {
      await this.postState();
    }

    try {
      const columns = await this.deps.catalogService.loadTableColumns(
        connectionName,
        state.targetLocation.database,
        state.targetLocation.schema,
        state.targetLocation.tableName,
      );
      if (this.disposed || this.sessionId !== sessionId) {
        return;
      }
      await this.deps.service.setTargetColumns(
        sessionId,
        targetTable,
        columns,
      );
    } catch (error) {
      if (this.disposed || this.sessionId !== sessionId) {
        return;
      }
      await this.deps.service.setTargetColumns(
        sessionId,
        targetTable,
        [],
        error instanceof Error ? error.message : String(error),
      );
    }

    if (this.disposed || this.sessionId !== sessionId) {
      return;
    }
    if (this.webviewReady) {
      await this.postState();
    }
    this.startBackgroundValidation();
  }

  private async postState(initial: boolean = false): Promise<void> {
    const state = this.getState();
    this.deps.onTargetTableChanged?.(state.targetTable);
    if (initial) {
      await this.deps.postMessage({
        type: "sessionInitialized",
        state,
      });
    } else {
      await this.deps.postMessage({
        type: "previewUpdated",
        state,
      });
    }
    await this.deps.postMessage({
      type: "validationUpdated",
      issues: state.issues,
      warnings: state.warnings,
      hasValidationErrors: state.hasValidationErrors,
    });
    await this.deps.postMessage({
      type: "sqlPreviewUpdated",
      executionPlan: state.executionPlan,
    });
  }

  private async postSqlPreview(): Promise<void> {
    const executionPlan = await this.deps.service.requestSqlPreview(
      this.requireSessionId(),
    );
    await this.deps.postMessage({
      type: "sqlPreviewUpdated",
      executionPlan,
    });
  }

  private resolvePreviewContent(kind: ImportWizardPreviewKind): {
    content: string;
    language: string;
    title: string;
  } {
    const state = this.getState();
    const executionPlan = state.executionPlan;

    if (kind === "create") {
      return {
        content: executionPlan.createTableSql,
        language: "sql",
        title: "Create Table Preview",
      };
    }

    if (kind === "load") {
      if (!executionPlan.loadSql) {
        throw new Error(
          "No load SQL preview is available for the current execution mode.",
        );
      }

      return {
        content: executionPlan.loadSql,
        language: "sql",
        title: "Load SQL Preview",
      };
    }

    return {
      content: renderExecutionPlanDocument(state),
      language: "markdown",
      title: "Advanced Import Plan",
    };
  }

  private async copySqlPreview(
    kind: ImportWizardPreviewKind,
  ): Promise<void> {
    const preview = this.resolvePreviewContent(kind);
    await vscode.env.clipboard.writeText(preview.content);
    vscode.window.showInformationMessage(
      `${preview.title} copied to clipboard.`,
    );
  }

  /**
   * Copy a ready-to-run SELECT for the just-imported table and close the
   * wizard, so the next step is verifying the rows in a SQL editor.
   */
  private async copyImportedTableSqlAndClose(): Promise<void> {
    const verification = this.verification;
    if (!verification) {
      throw new Error("No completed import is available.");
    }
    await vscode.env.clipboard.writeText(verification.sql);
    vscode.window.showInformationMessage(
      `Verification SQL for ${verification.tableName} copied to clipboard.`,
    );
    this.deps.onClose?.();
  }

  private buildVerificationSql(
    state: ImportWizardState,
  ): { sql: string; tableName: string } | undefined {
    const connectionDetails = this.currentOptions?.connectionDetails;
    if (!connectionDetails || !state.targetLocation.tableName?.trim()) {
      return undefined;
    }
    try {
      const qualifiedTable = composeImportTargetTable(
        state.targetLocation,
        connectionDetails,
        state.databaseKind,
      );
      const columns = state.columns
        .filter((column) => column.included)
        .sort((left, right) => left.order - right.order)
        .map((column) => formatIdentifierForSql(column.targetName, state.databaseKind))
        .filter((column) => column.length > 0);
      // Oracle rejects AS for table aliases; the other supported dialects
      // accept the explicit alias form.
      const tableAlias = state.databaseKind === "oracle" ? "T1" : "AS T1";
      const sql = columns.length > 0
        ? `SELECT ${columns.map((column) => `T1.${column}`).join(", ")}\nFROM ${qualifiedTable} ${tableAlias};\n`
        : `SELECT *\nFROM ${qualifiedTable};\n`;
      return { sql, tableName: state.targetTable };
    } catch {
      // A partial session state must not turn a successful import into an error.
      return undefined;
    }
  }

  private async openSqlPreview(
    kind: ImportWizardPreviewKind,
  ): Promise<void> {
    const preview = this.resolvePreviewContent(kind);
    const document = await vscode.workspace.openTextDocument({
      content: preview.content,
      language: preview.language,
    });
    if (this.connectionName) {
      this.deps.connectionManager.setDocumentConnection(
        document.uri.toString(),
        this.connectionName,
      );
    }
    await vscode.window.showTextDocument(document, { preview: false });
  }

  private async handleWorkflowResult(
    state: ImportWizardState,
    result: ImportResult,
  ): Promise<void> {
    const workflowMarkdown =
      result.details?.snowflakeWorkflow?.workflowMarkdown;
    const content = workflowMarkdown || renderExecutionPlanDocument(state);
    const document = await vscode.workspace.openTextDocument({
      content,
      language: "markdown",
    });
    if (this.connectionName) {
      this.deps.connectionManager.setDocumentConnection(
        document.uri.toString(),
        this.connectionName,
      );
    }
    await vscode.window.showTextDocument(document, { preview: false });
  }

  /**
   * Maps the importer's text progress to the two phases shown in the wizard:
   * external data transfer (measurable) and database processing (indeterminate).
   */
  private mapExecutionProgress(
    message: string,
    detail?: ImportProgressDetail,
  ): ImportExecutionProgress | undefined {
    const previous = this.lastExecutionProgress;

    if (detail?.loadStatus) {
      return {
        phase: previous?.phase === "processing" ? "processing" : "transfer",
        percent: previous?.percent,
        message: "Database load status",
        rowsProcessed: previous?.rowsProcessed,
        totalRows: previous?.totalRows,
        bytesRead: previous?.bytesRead,
        bytesTotal: previous?.bytesTotal,
        loadStatus: detail.loadStatus,
      };
    }

    const bytesRead = typeof detail?.bytesRead === "number" ? detail.bytesRead : undefined;
    const bytesTotal = typeof detail?.bytesTotal === "number" && detail.bytesTotal > 0
      ? detail.bytesTotal
      : undefined;

    const importing = /^Importing:\s*(\d+)% complete \(([\d,]+)\s*\/\s*([\d,]+) rows\)/i.exec(message);
    if (importing) {
      const percent = Math.max(0, Math.min(100, Number(importing[1])));
      const rowsProcessed = Number(importing[2].replace(/,/g, ""));
      const totalRows = Number(importing[3].replace(/,/g, ""));
      const measuredPercent = totalRows > 0 ? percent : undefined;
      const processing = previous?.phase === "processing"
        || (measuredPercent !== undefined && measuredPercent >= 100);
      return {
        phase: processing ? "processing" : "transfer",
        percent: processing ? 100 : measuredPercent,
        message: processing ? "Database processing…" : "Transferring data to the database…",
        rowsProcessed,
        totalRows,
        bytesRead: bytesRead ?? previous?.bytesRead,
        bytesTotal: bytesTotal ?? previous?.bytesTotal,
        loadStatus: previous?.loadStatus,
      };
    }

    if (/Transfer complete[.;]?\s*Database processing/i.test(message)) {
      return {
        phase: "processing",
        percent: 100,
        message: "Database processing…",
        rowsProcessed: previous?.rowsProcessed,
        totalRows: previous?.totalRows,
        bytesRead: bytesRead ?? previous?.bytesRead,
        bytesTotal: bytesTotal ?? previous?.bytesTotal,
        loadStatus: previous?.loadStatus,
      };
    }
    if (/Executing CREATE TABLE with EXTERNAL data|Loading rows from external stream/i.test(message)) {
      return {
        phase: "transfer",
        percent: 0,
        message: "Transferring data to the database…",
        loadStatus: previous?.loadStatus,
      };
    }
    if (/^Analyzing source:\s*(\d+)%/i.test(message)) {
      const percent = /^Analyzing source:\s*(\d+)%/i.exec(message)?.[1];
      return { phase: "preparing", message: `Analyzing source… ${percent}%` };
    }
    if (/^Analyzing (data types|Excel file types)/i.test(message)) {
      return { phase: "preparing", message: "Analyzing column types…" };
    }
    if (/^Analyzed\s+[\d,]+\s+rows/i.test(message)) {
      return { phase: "preparing", message };
    }
    if (/^Analysis complete:/i.test(message)) {
      return { phase: "preparing", message: "Type analysis complete" };
    }
    if (/^Connecting to database/i.test(message)) {
      return { phase: "preparing", message: "Connecting to the database…" };
    }
    if (/^Preparing data stream/i.test(message)) {
      return { phase: "preparing", message: "Preparing the data stream…" };
    }
    if (/^Creating target table/i.test(message)) {
      return { phase: "preparing", message: "Creating the target table…" };
    }
    return undefined;
  }

  private shouldPostExecutionProgress(progress: ImportExecutionProgress): boolean {
    const previous = this.lastExecutionProgress;
    if (!previous) {
      return true;
    }

    const statusChanged = Boolean(progress.loadStatus) && (
      !previous.loadStatus
      || previous.loadStatus.planId !== progress.loadStatus?.planId
      || previous.loadStatus.rowsInserted !== progress.loadStatus?.rowsInserted
      || previous.loadStatus.rowsRejected !== progress.loadStatus?.rowsRejected
      || previous.loadStatus.bytesProcessed !== progress.loadStatus?.bytesProcessed
      || previous.loadStatus.bytesDownloaded !== progress.loadStatus?.bytesDownloaded
    );
    if (statusChanged) {
      return true;
    }

    if (previous.phase !== progress.phase || previous.percent !== progress.percent) {
      return true;
    }

    if (previous.totalRows !== progress.totalRows) {
      return true;
    }

    if (previous.message !== progress.message) {
      return true;
    }

    return (previous.bytesRead !== progress.bytesRead || previous.rowsProcessed !== progress.rowsProcessed)
      && Date.now() - this.lastExecutionProgressAt >= 500;
  }

  private async executeImport(): Promise<void> {
    if (this.isExecuting || this.isTransitioning) {
      return;
    }
    const sessionId = this.requireSessionId();
    const state = this.getState();
    this.isExecuting = true;
    this.lastExecutionProgress = undefined;
    this.lastExecutionProgressAt = 0;

    try {
      await this.deps.postMessage({ type: "executionStarted" });

      let ignoreValidationErrors = false;
      if (state.hasValidationErrors) {
        const choice = await vscode.window.showWarningMessage(
          `${state.issues.length} cell(s) failed validation. Import anyway? Rows may still be rejected by the database.`,
          { modal: true },
          "Import Anyway",
        );
        if (choice !== "Import Anyway") {
          await this.deps.postMessage({
            type: "executionFinished",
            result: { success: false, message: "Import cancelled." },
          });
          return;
        }
        ignoreValidationErrors = true;
      }

      const result = await vscode.window.withProgress<ImportResult>(
        {
          location: vscode.ProgressLocation.Window,
          title: "Running advanced import...",
          cancellable: true,
        },
        async (progress, token) =>
          this.deps.service.executeImport(
            sessionId,
            (message, increment, _logToOutput, detail) => {
              progress.report({ message, increment });
              const mapped = this.mapExecutionProgress(message, detail);
              if (mapped && this.shouldPostExecutionProgress(mapped)) {
                this.lastExecutionProgress = mapped;
                this.lastExecutionProgressAt = Date.now();
                void this.deps.postMessage({
                  type: "executionProgress",
                  progress: mapped,
                });
              }
            },
            () => this.disposed || token.isCancellationRequested,
            { ignoreValidationErrors },
          ),
      );

      if (this.disposed) {
        return;
      }

      if (!result.success && state.executionPlan.mode === "workflow") {
        await this.handleWorkflowResult(state, result);
      } else if (!result.success) {
        throw new Error(result.message);
      } else {
        this.verification = this.buildVerificationSql(state);
        vscode.window.showInformationMessage(
          `Data imported successfully to table: ${state.targetTable}`,
        );
        void vscode.commands.executeCommand('netezza.refreshSchema');
      }

      await this.deps.postMessage({ type: "executionFinished", result });
    } catch (error) {
      if (this.disposed) {
        return;
      }
      if (await presentAccessError(error, {
        outputChannel: getOutputChannel(),
        operation: "Advanced import",
      })) {
        await this.deps.postMessage({
          type: "executionFailed",
          message: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      vscode.window.showErrorMessage(`Advanced import failed: ${message}`);
      await this.deps.postMessage({ type: "executionFailed", message });
    } finally {
      this.isExecuting = false;
    }
  }
}
