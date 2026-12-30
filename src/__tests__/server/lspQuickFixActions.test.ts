import { TextDocument } from "vscode-languageserver-textdocument";
import type { CodeAction, Diagnostic } from "vscode-languageserver/node";
import { buildLspQuickFixActions } from "../../server/handlers/signatureAndCodeActionHandlers";

function diagnosticFor(document: TextDocument, code: string, text: string): Diagnostic {
  const start = document.getText().indexOf(text);
  return {
    code,
    message: code,
    range: {
      start: document.positionAt(start),
      end: document.positionAt(start + text.length),
    },
  };
}

async function actionsFor(sql: string, code: string, text: string): Promise<CodeAction[]> {
  const document = TextDocument.create("file:///lsp-quick-fix.sql", "sql", 1, sql);
  const actions = await buildLspQuickFixActions({
    document,
    diagnostics: [diagnosticFor(document, code, text)],
    databaseKind: "netezza",
  });
  return (actions ?? []) as CodeAction[];
}

describe("buildLspQuickFixActions", () => {
  it("requires review for a visible alias suggestion", async () => {
    const document = TextDocument.create("file:///fix.sql", "sql", 1, "SELECT x.id FROM orders o");
    const diagnostic = diagnosticFor(document, "SQL003", "x");
    diagnostic.data = { suggestedFix: "o" };
    const actions = await buildLspQuickFixActions({ document, diagnostics: [diagnostic], databaseKind: "netezza" });
    const action = actions?.[0] as CodeAction;
    expect(action?.edit?.changes?.[document.uri]).toEqual([{ range: diagnostic.range, newText: "o" }]);
    expect(action?.isPreferred).toBe(false);
    expect(action?.data).toEqual({ safety: "review-required", fixAllEligible: false });
  });

  it.each(["mysql", "postgresql", "oracle", "netezza", "db2", "mssql"] as const)(
    "quotes column corrections in %s", async databaseKind => {
      const document = TextDocument.create("file:///fix.sql", "sql", 1, "SELECT orderid FROM orders");
      const diagnostic = diagnosticFor(document, "SQL004", "orderid");
      diagnostic.data = { suggestedFix: "order id" };
      const actions = await buildLspQuickFixActions({ document, diagnostics: [diagnostic], databaseKind });
      const action = actions?.[0] as CodeAction;
      expect(action?.edit?.changes?.[document.uri][0].newText).toBe(databaseKind === "mysql" ? "`order id`" : '"order id"');
    },
  );

  it("rejects suggestions produced for a previous edit", async () => {
    const document = TextDocument.create("file:///fix.sql", "sql", 2, "SELECT y.id FROM orders o");
    const diagnostic = diagnosticFor(document, "SQL003", "y");
    diagnostic.data = { suggestedFix: "o", documentVersion: 1 };
    expect(await buildLspQuickFixActions({ document, diagnostics: [diagnostic], databaseKind: "netezza" })).toBeNull();
  });

  it("attaches safe, Fix All eligible policy to SQL012", async () => {
    const [action] = await actionsFor("CREATE TABLE t (name VARCHAR)", "SQL012", "VARCHAR");
    expect(action?.data).toEqual({ safety: "safe", fixAllEligible: true });
    expect(action?.isPreferred).toBe(true);
  });

  it("marks SQL019 unused-alias removal unsafe and not preferred", async () => {
    const [action] = await actionsFor("SELECT 1 FROM t x", "SQL019", "x");
    expect(action?.title).toBe("Remove unused alias");
    expect(action?.data).toEqual({ safety: "unsafe", fixAllEligible: false });
    expect(action?.isPreferred).toBe(false);
  });
});
