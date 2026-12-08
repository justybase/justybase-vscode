import * as vscode from 'vscode';
import type { JoinKnowledgeCommandOptions } from '../../commands/joinKnowledgeCommands';
import { activateJoinKnowledge } from '../../activation/joinKnowledgeRegistration';
import { WorkspaceIndexCoordinator } from '../../knowledge/workspaceIndexCoordinator';

const mockState: {
    commandOptions?: JoinKnowledgeCommandOptions;
    ghostCallback?: (
        documentUri: string,
        position: { line: number; character: number },
        mode: string,
        groupBy: readonly string[],
    ) => Promise<unknown>;
    configListener?: (event: { affectsConfiguration: (section: string) => boolean }) => void;
    indexStart: jest.Mock;
    indexStatus: jest.Mock;
    indexRebuild: jest.Mock;
    loggerWarn: jest.Mock;
} = {
    indexStart: jest.fn(),
    indexStatus: jest.fn(),
    indexRebuild: jest.fn(),
    loggerWarn: jest.fn(),
};

jest.mock('vscode');
jest.mock('../../commands/joinKnowledgeCommands', () => ({
    registerJoinKnowledgeCommands: jest.fn((_service: unknown, options: JoinKnowledgeCommandOptions) => {
        mockState.commandOptions = options;
        return [];
    }),
}));
jest.mock('../../knowledge/joinKnowledgeFilePersistence', () => ({
    FileJoinKnowledgePersistence: jest.fn(),
}));
jest.mock('../../knowledge/joinKnowledgeRuntime', () => ({
    setJoinKnowledgeExecutionCapture: jest.fn(),
    setJoinKnowledgeService: jest.fn(),
    setWorkspaceIndexCoordinator: jest.fn(),
}));
jest.mock('../../knowledge/joinKnowledgeExecution', () => ({
    JoinKnowledgeExecutionCapture: jest.fn(),
}));
jest.mock('../../activation/joinKnowledgeHistoryLearning', () => ({
    createHistoryLearning: jest.fn(() => ({
        runInteractive: jest.fn(),
        runAutomatic: jest.fn(),
    })),
}));
jest.mock('../../knowledge/joinKnowledgeService', () => ({
    JoinKnowledgeService: jest.fn(() => ({
        initialize: jest.fn().mockResolvedValue(undefined),
        onDidChange: jest.fn(() => ({ dispose: jest.fn() })),
    })),
}));
jest.mock('../../knowledge/workspaceIndexCoordinator', () => ({
    WorkspaceIndexCoordinator: jest.fn(() => ({
        start: mockState.indexStart,
        getStatus: mockState.indexStatus,
        rebuild: mockState.indexRebuild,
        dispose: jest.fn(),
    })),
}));
jest.mock('../../utils/logger', () => ({
    tryGetLogger: jest.fn(() => ({ info: jest.fn(), warn: mockState.loggerWarn })),
}));
jest.mock('../../providers/joinGhostTextProvider', () => ({
    ACCEPT_JOIN_GHOST_COMMAND: 'test.acceptJoinGhost',
    JoinGhostTextProvider: jest.fn((callback: typeof mockState.ghostCallback) => {
        mockState.ghostCallback = callback;
        return { provideInlineCompletionItems: jest.fn() };
    }),
    readGhostTextSettings: jest.fn(() => ({})),
}));
jest.mock('../../knowledge/joinGhostStats', () => ({
    JoinGhostStats: jest.fn(() => ({ snapshot: jest.fn(), recordAccepted: jest.fn() })),
}));
jest.mock('../../activation/lspRegistration', () => ({
    notifyJoinKnowledgeChanged: jest.fn(),
    notifyJoinKnowledgeIndexChanged: jest.fn(),
    requestJoinGhostSuggestion: jest.fn().mockResolvedValue(undefined),
    requestJoinKnowledgeSuggestions: jest.fn().mockResolvedValue([]),
}));

const CoordinatorMock = WorkspaceIndexCoordinator as unknown as jest.Mock;

function makeContext(storageRoot: string | null = '/workspace-storage'): vscode.ExtensionContext {
    return {
        subscriptions: [],
        storageUri: storageRoot ? ({ fsPath: storageRoot } as vscode.Uri) : undefined,
        globalStorageUri: undefined,
        globalState: { get: jest.fn(), update: jest.fn() },
    } as unknown as vscode.ExtensionContext;
}

describe('JOIN knowledge lazy workspace index', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        CoordinatorMock.mockClear();
        mockState.commandOptions = undefined;
        mockState.ghostCallback = undefined;
        mockState.configListener = undefined;
        mockState.indexStart.mockResolvedValue(undefined);
        mockState.indexStatus.mockReturnValue({ state: 'idle' });
        mockState.indexRebuild.mockResolvedValue({ state: 'ready' });
        (vscode.commands.registerCommand as jest.Mock).mockReturnValue({ dispose: jest.fn() });
        (vscode.languages.registerInlineCompletionItemProvider as jest.Mock).mockReturnValue({ dispose: jest.fn() });
        (vscode.workspace.onDidChangeConfiguration as jest.Mock).mockImplementation(
            (listener: typeof mockState.configListener) => {
                mockState.configListener = listener;
                return { dispose: jest.fn() };
            },
        );
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('does not start indexing during activation and reuses the first start', async () => {
        await activateJoinKnowledge(makeContext());

        expect(mockState.indexStart).not.toHaveBeenCalled();
        const options = mockState.commandOptions;
        expect(options?.getIndexStatus?.()).toEqual({ state: 'idle' });
        expect(mockState.indexStart).toHaveBeenCalledTimes(1);

        options?.getIndexStatus?.();
        await options?.getJoinSuggestions?.('file:///query.sql', { line: 0, character: 0 });
        await options?.rebuildIndex?.();
        await mockState.ghostCallback?.(
            'file:///query.sql',
            { line: 0, character: 0 },
            'join',
            [],
        );

        expect(mockState.indexStart).toHaveBeenCalledTimes(1);
        expect(mockState.indexRebuild).toHaveBeenCalledTimes(1);
    });

    it('starts indexing when the setting is enabled', async () => {
        (vscode.workspace.getConfiguration as jest.Mock).mockReturnValue({
            get: jest.fn((key: string, defaultValue: unknown) =>
                key === 'joinKnowledgeIndex' ? true : defaultValue),
        });
        await activateJoinKnowledge(makeContext());

        mockState.configListener?.({
            affectsConfiguration: (section: string) => section === 'justybase.sql.joinKnowledgeIndex',
        });
        await Promise.resolve();

        expect(mockState.indexStart).toHaveBeenCalledTimes(1);
    });

    it('logs a rejected index start without retrying it', async () => {
        mockState.indexStart.mockRejectedValueOnce('index unavailable');

        await activateJoinKnowledge(makeContext());
        mockState.commandOptions?.getIndexStatus?.();
        await Promise.resolve();
        mockState.commandOptions?.getIndexStatus?.();
        await Promise.resolve();

        expect(mockState.indexStart).toHaveBeenCalledTimes(1);
        expect(mockState.loggerWarn).toHaveBeenCalledWith(
            'JOIN knowledge workspace index could not start: index unavailable',
        );
    });

    it('keeps commands available without storage and without an index', async () => {
        await activateJoinKnowledge(makeContext(null));

        expect(CoordinatorMock).not.toHaveBeenCalled();
        const options = mockState.commandOptions;
        expect(options?.getIndexStatus?.()).toBeUndefined();
        expect(options?.rebuildIndex).toBeUndefined();
        await expect(
            options?.getJoinSuggestions?.('file:///query.sql', { line: 0, character: 0 }),
        ).resolves.toEqual([]);
    });
});
