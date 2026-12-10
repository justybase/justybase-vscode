import type { IToken } from "chevrotain";

export type ProcedureParamMode = "IN" | "OUT" | "INOUT";

export interface ProcedureScopeDiagnostic {
  code: string;
  message: string;
  token: IToken;
  severity: "error" | "warning" | "information";
}

/** A locally declared PL/SQL type (RECORD, collection, REF CURSOR, SUBTYPE). */
export interface ProcedureLocalType {
  kind: "record" | "collection" | "refCursor" | "subtype";
  /** RECORD fields: upper-cased field name to its declared type text. */
  fields?: ReadonlyMap<string, string>;
  /** SUBTYPE base type text (upper-cased, parameter list stripped). */
  baseType?: string;
}

export interface ResolvedLocalVariableType {
  /** Type exactly as declared for the variable (upper-cased, no parameters). */
  declaredType: string;
  /** Terminal type name after following SUBTYPE aliases. */
  resolvedTypeName: string;
  def: ProcedureLocalType;
}

function normalizeTypeKey(name: string): string {
  return name.trim().replace(/^"|"$/g, "").toUpperCase().split("(")[0].trim();
}

export class ProcedureScopeBuilder {
  private readonly parameters = new Map<string, { mode: ProcedureParamMode; assigned: boolean; token: IToken }>();
  private readonly variables = new Map<string, { token: IToken; used: boolean }>();
  private readonly types = new Map<string, ProcedureLocalType>();
  private readonly variableTypes = new Map<string, string>();
  private hasReturnsClause = false;
  private hasReturnStatement = false;
  private returnsToken: IToken | undefined;
  /**
   * Netezza NZPLSQL allows a procedure with RETURNS to fall off the end
   * without RETURN (live-verified: CREATE ok, CALL ok, result is NULL), so
   * the Netezza visitor disables this check. Oracle keeps it enabled:
   * a FUNCTION ... RETURN without RETURN is genuinely suspicious.
   */
  private checkMissingReturn = true;
  private readonly diagnostics: ProcedureScopeDiagnostic[] = [];

  reset(): void {
    this.parameters.clear();
    this.variables.clear();
    this.types.clear();
    this.variableTypes.clear();
    this.hasReturnsClause = false;
    this.hasReturnStatement = false;
    this.returnsToken = undefined;
    this.diagnostics.length = 0;
  }

  registerParameter(name: string, mode: ProcedureParamMode, token: IToken): void {
    this.parameters.set(name.toUpperCase(), { mode, assigned: mode === "IN", token });
  }

  registerVariable(name: string, token: IToken): void {
    const key = name.toUpperCase();
    if (!this.variables.has(key)) this.variables.set(key, { token, used: false });
  }

  /** Explicit cursors share the variable namespace for usage tracking. */
  registerCursor(name: string, token: IToken): void {
    this.registerVariable(name, token);
  }

  registerType(name: string, def: ProcedureLocalType): void {
    const key = normalizeTypeKey(name);
    if (key && !this.types.has(key)) this.types.set(key, def);
  }

  hasType(name: string): boolean {
    return this.types.has(normalizeTypeKey(name));
  }

  getType(name: string): ProcedureLocalType | undefined {
    return this.types.get(normalizeTypeKey(name));
  }

  registerVariableType(variableName: string, typeName: string): void {
    const key = variableName.toUpperCase();
    const normalized = normalizeTypeKey(typeName);
    if (normalized && !this.variableTypes.has(key)) {
      this.variableTypes.set(key, normalized);
    }
  }

  getVariableType(variableName: string): string | undefined {
    return this.variableTypes.get(variableName.toUpperCase());
  }

  /**
   * Resolves a variable's declared type through SUBTYPE aliases to the
   * terminal local type definition, or undefined when the declared type is
   * not a locally registered type (builtin, %TYPE/%ROWTYPE, external).
   */
  resolveLocalVariableType(variableName: string): ResolvedLocalVariableType | undefined {
    const declaredType = this.getVariableType(variableName);
    if (!declaredType) return undefined;
    const resolved = this.resolveLocalType(declaredType);
    if (!resolved) return undefined;
    return { declaredType, resolvedTypeName: resolved.resolvedTypeName, def: resolved.def };
  }

  /** Follows SUBTYPE aliases from a type name to its terminal local definition. */
  resolveLocalType(typeName: string): { resolvedTypeName: string; def: ProcedureLocalType } | undefined {
    let current = normalizeTypeKey(typeName);
    for (let depth = 0; depth < 8; depth++) {
      const def = this.types.get(current);
      if (!def) return undefined;
      if (def.kind !== "subtype") {
        return { resolvedTypeName: current, def };
      }
      if (!def.baseType) return undefined;
      current = normalizeTypeKey(def.baseType);
    }
    return undefined;
  }

  reportUnknownRecordField(token: IToken, typeName: string, fieldName: string): void {
    this.diagnostics.push({
      code: "SQL042",
      message: `Record type '${typeName}' has no field '${fieldName}'`,
      token,
      severity: "error",
    });
  }

  reportInvalidFieldAccess(token: IToken, variableName: string, typeName: string): void {
    this.diagnostics.push({
      code: "SQL043",
      message: `Variable '${variableName}' of type '${typeName}' has no fields`,
      token,
      severity: "error",
    });
  }

  reportInvalidSubscript(token: IToken, variableName: string, typeName: string): void {
    this.diagnostics.push({
      code: "SQL043",
      message: `Variable '${variableName}' of type '${typeName}' cannot be subscripted`,
      token,
      severity: "error",
    });
  }

  markNameUsed(name: string): void {
    const variable = this.variables.get(name.toUpperCase());
    if (variable) {
      variable.used = true;
      return;
    }
    const parameter = this.parameters.get(name.toUpperCase());
    if (parameter) parameter.assigned = true;
  }

  markNameAssigned(name: string): void {
    this.markNameUsed(name);
  }

  setHasReturns(token: IToken): void {
    this.hasReturnsClause = true;
    this.returnsToken = token;
  }

  setHasReturn(): void {
    this.hasReturnStatement = true;
  }

  setMissingReturnCheckEnabled(enabled: boolean): void {
    this.checkMissingReturn = enabled;
  }

  checkStandaloneSelect(selectToken: IToken, hasInto: boolean): void {
    if (!hasInto) {
      this.diagnostics.push({
        code: "SQL037",
        message: "Possibly standalone SELECT in procedure should use INTO or PERFORM if the result is expected to be consumed",
        token: selectToken,
        severity: "information",
      });
    }
  }

  reportUnclosedCase(caseToken: IToken): void {
    this.diagnostics.push({ code: "SQL041", message: "CASE expression must end with END", token: caseToken, severity: "error" });
  }

  finalize(): ProcedureScopeDiagnostic[] {
    if (this.checkMissingReturn && this.hasReturnsClause && !this.hasReturnStatement && this.returnsToken) {
      this.diagnostics.push({ code: "SQL038", message: "Procedure declares RETURNS but has no RETURN statement", token: this.returnsToken, severity: "warning" });
    }
    for (const [name, variable] of this.variables) {
      if (!variable.used) this.diagnostics.push({ code: "SQL039", message: `Variable '${name}' is declared but never used`, token: variable.token, severity: "information" });
    }
    for (const [name, parameter] of this.parameters) {
      if ((parameter.mode === "OUT" || parameter.mode === "INOUT") && !parameter.assigned) {
        this.diagnostics.push({ code: "SQL040", message: `OUT/INOUT parameter '${name}' is possibly not assigned a value`, token: parameter.token, severity: "warning" });
      }
    }
    return [...this.diagnostics];
  }
}
