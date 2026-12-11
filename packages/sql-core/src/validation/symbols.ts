import { CstNode, type IToken } from 'chevrotain'
import { getOrderedReferenceTokens, isCstNode, isToken } from "./referenceTokenCollector"
import { parseNetezzaSqlStatements, type NetezzaSqlParseResult } from "../parser/runtime"

export type SqlRenameSymbolKind = 'cte' | 'table_alias' | 'table' | 'local_variable'
type SqlRenameSymbolRole = 'definition' | 'reference'

export interface SqlRenameOccurrence {
    kind: SqlRenameSymbolKind
    role: SqlRenameSymbolRole
    startOffset: number
    endOffset: number
    text: string
}

export interface SqlRenameResolution {
    kind: SqlRenameSymbolKind
    name: string
    target: SqlRenameOccurrence
    occurrences: SqlRenameOccurrence[]
    otherDefinitionNames?: string[]
    /** Exposed names of unaliased physical relations; they bind qualifiers too. */
    exposedRelationNames?: string[]
}

export interface SqlSymbolUsage {
    kind: SqlRenameSymbolKind
    name: string
    occurrences: SqlRenameOccurrence[]
}

/**
 * Token types that can introduce a CTE or a table alias. If none of them is
 * present, the unused-symbol warnings (SQL018/SQL019) cannot fire, so callers
 * can skip the full CST symbol walk.
 */
const UNUSED_SYMBOL_TOKEN_NAMES: ReadonlySet<string> = new Set([
    'With',
    'From',
    'Join',
    'Update',
    'Delete',
    'Merge',
])

export function mayContainUnusedSymbolDefinitions(tokens: readonly IToken[]): boolean {
    for (const token of tokens) {
        if (UNUSED_SYMBOL_TOKEN_NAMES.has(token.tokenType.name)) {
            return true
        }
    }
    return false
}

interface SqlSymbolDefinition {
    id: string
    kind: SqlRenameSymbolKind
    normalizedName: string
    displayName: string
}

interface SqlRenameOccurrenceInternal extends SqlRenameOccurrence {
    symbolId: string
}

class SqlSymbolCollector {
    private readonly cteScopes: Array<Map<string, SqlSymbolDefinition>> = [new Map()]
    private readonly aliasScopes: Array<Map<string, SqlSymbolDefinition>> = []
    private readonly localVariableScopes: Array<Map<string, SqlSymbolDefinition>> = []
    private readonly createdTables = new Map<string, SqlSymbolDefinition>()
    private readonly unresolvedAliasQualifiers: IToken[][] = []
    private readonly definitions = new Map<string, SqlSymbolDefinition>()
    private readonly occurrences: SqlRenameOccurrenceInternal[] = []
    readonly exposedRelationNames = new Set<string>()
    private nextSymbolId = 1

    collect(root: CstNode): void {
        this.visitNode(root)
    }

    getOccurrences(): SqlRenameOccurrenceInternal[] {
        return [...this.occurrences].sort((a, b) => a.startOffset - b.startOffset)
    }

    getSymbolDisplayName(symbolId: string): string | undefined {
        return this.definitions.get(symbolId)?.displayName
    }

    getDefinitions(): SqlSymbolDefinition[] {
        return Array.from(this.definitions.values())
    }

    private visitNode(node: CstNode): void {
        switch (node.name) {
            case 'withStatement':
                this.visitWithStatement(node)
                return
            case 'withAnyStatement':
                this.visitWithAnyStatement(node)
                return
            case 'insertWithClause':
                this.visitInsertWithClause(node)
                return
            case 'cteDefinition':
                this.visitCteDefinition(node)
                return
            case 'insertCteDefinition':
                this.visitInsertCteDefinition(node)
                return
            case 'selectStatement':
                this.visitSelectStatement(node)
                return
            case 'selectClause':
                this.visitSelectClause(node)
                return
            case 'createProcedureStatement':
                if (this.getChildNodes(node, 'oracleAnonymousBlock').length > 0) {
                    this.visitOracleRoutine(node)
                    return
                }
                this.visitChildren(node)
                return
            case 'oraclePackageUnit':
                this.visitChildren(node)
                return
            case 'oraclePackageRoutine':
                this.visitOracleRoutine(node)
                return
            case 'oracleAnonymousBlock':
                this.visitOracleAnonymousBlock(node)
                return
            case 'oracleVariableDeclaration':
                this.visitOracleVariableDeclaration(node)
                return
            case 'oracleProcedureArgumentWithMode':
            case 'oracleProcedureArgumentWithoutMode':
                this.visitOracleProcedureArgument(node)
                return
            case 'oracleForStatement':
                this.visitOracleForStatement(node)
                return
            case 'createTableStatement':
                this.visitCreateTableStatement(node)
                return
            case 'updateStatement':
                this.visitUpdateStatement(node)
                return
            case 'insertStatement':
                this.visitInsertStatement(node)
                return
            case 'deleteStatement':
                this.visitDeleteStatement(node)
                return
            case 'mergeStatement':
                this.visitMergeStatement(node)
                return
            case 'dropStatement':
                this.visitDropStatement(node)
                return
            case 'truncateStatement':
                this.visitTruncateStatement(node)
                return
            case 'tableSource':
                this.visitTableSource(node)
                return
            case 'columnReference':
                this.visitColumnReference(node)
                return
            case 'starExpression':
                this.visitStarExpression(node)
                return
            default:
                this.visitChildren(node)
        }
    }

    private visitChildren(node: CstNode): void {
        const children = node.children ?? {}
        for (const key in children) {
            const value = children[key]
            if (!Array.isArray(value)) continue
            for (let index = 0; index < value.length; index++) {
                const child = value[index]
                if (isCstNode(child)) {
                    this.visitNode(child)
                }
            }
        }
    }

    private visitWithStatement(node: CstNode): void {
        this.pushCteScope()
        try {
            this.getChildNodes(node, 'cteDefinition').forEach(definition => this.visitNode(definition))
            const selectStatement = this.getFirstChildNode(node, 'selectStatement')
            if (selectStatement) {
                this.visitNode(selectStatement)
            }
        } finally {
            this.popCteScope()
        }
    }

    private visitWithAnyStatement(node: CstNode): void {
        this.pushCteScope()
        try {
            this.getChildNodes(node, 'cteDefinition').forEach(definition => this.visitNode(definition))

            const mainStatement =
                this.getFirstChildNode(node, 'selectStatement')
                ?? this.getFirstChildNode(node, 'insertStatement')
                ?? this.getFirstChildNode(node, 'updateStatement')
                ?? this.getFirstChildNode(node, 'deleteStatement')

            if (mainStatement) {
                this.visitNode(mainStatement)
            }
        } finally {
            this.popCteScope()
        }
    }

    private visitInsertWithClause(node: CstNode): void {
        this.pushCteScope()
        try {
            this.getChildNodes(node, 'insertCteDefinition').forEach(definition => this.visitNode(definition))
            const selectStatement = this.getFirstChildNode(node, 'selectStatement')
            if (selectStatement) {
                this.visitNode(selectStatement)
            }
        } finally {
            this.popCteScope()
        }
    }

    private visitCteDefinition(node: CstNode): void {
        const cteToken = this.getFirstToken(node, 'Identifier')
        if (cteToken) {
            const cteSymbol = this.createDefinition('cte', cteToken)
            this.getCurrentCteScope().set(cteSymbol.normalizedName, cteSymbol)
        }

        const nestedQuery = this.getFirstChildNode(node, 'withStatement') ?? this.getFirstChildNode(node, 'selectStatement')
        if (nestedQuery) {
            this.visitNode(nestedQuery)
        }
    }

    private visitInsertCteDefinition(node: CstNode): void {
        const cteToken = this.getFirstToken(node, 'Identifier')
        if (cteToken) {
            const cteSymbol = this.createDefinition('cte', cteToken)
            this.getCurrentCteScope().set(cteSymbol.normalizedName, cteSymbol)
        }

        const nestedQuery = this.getFirstChildNode(node, 'withStatement') ?? this.getFirstChildNode(node, 'selectStatement')
        if (nestedQuery) {
            this.visitNode(nestedQuery)
        }
    }

    private visitSelectStatement(node: CstNode): void {
        this.pushAliasScope()
        try {
            // Pre-bind FROM aliases so references anywhere in the statement
            // (including correlated subqueries) resolve against them. In
            // every dialect grammar tableSource only occurs under
            // fromClause (tableReference/joinClause/APPLY nest inside it),
            // so the pre-pass can start there instead of walking the whole
            // statement again. Grammars without a fromClause node keep the
            // generic full-subtree walk.
            const fromClauses = this.getChildNodes(node, 'fromClause')
            if (fromClauses.length > 0) {
                for (const fromClause of fromClauses) this.bindAliasesPrePass(fromClause, fromClause)
            } else {
                this.bindAliasesPrePass(node, node)
            }
            this.visitChildren(node)
        } finally {
            this.popAliasScope()
        }
    }

    private bindAliasesPrePass(current: CstNode, root: CstNode): void {
        if (
            current !== root
            && (current.name === 'selectStatement'
                || current.name === 'withStatement'
                || current.name === 'withAnyStatement')
        ) {
            return
        }
        if (current.name === 'tableSource') this.bindTableSource(current, false)
        const children = current.children ?? {}
        for (const key in children) {
            const value = children[key]
            if (!Array.isArray(value)) continue
            for (let index = 0; index < value.length; index++) {
                const child = value[index]
                if (isCstNode(child)) this.bindAliasesPrePass(child, root)
            }
        }
    }

    private visitSelectClause(node: CstNode): void {
        const intoClause = this.getFirstChildNode(node, 'intoClause')
        const targetIdentifier = intoClause
            ? this.getFirstChildNode(intoClause, 'identifier')
            : undefined
        const targetToken = this.getFirstTokenFromCst(targetIdentifier)

        if (targetToken && this.normalizeIdentifier(targetToken).trim().startsWith('#')) {
            const symbol = this.createDefinition('table', targetToken)
            this.createdTables.set(symbol.normalizedName, symbol)
        }

        this.visitChildren(node)
    }

    private visitInsertStatement(node: CstNode): void {
        this.registerTableNameReference(this.getFirstChildNode(node, 'tableName'))
        this.visitChildren(node)
    }

    private visitOracleRoutine(node: CstNode): void {
        this.pushLocalVariableScope()
        try {
            this.visitChildren(node)
        } finally {
            this.popLocalVariableScope()
        }
    }

    private visitOracleAnonymousBlock(node: CstNode): void {
        const ownsScope = this.localVariableScopes.length === 0
        if (ownsScope) {
            this.pushLocalVariableScope()
        }
        try {
            this.visitChildren(node)
        } finally {
            if (ownsScope) {
                this.popLocalVariableScope()
            }
        }
    }

    private visitOracleVariableDeclaration(node: CstNode): void {
        const identifier = this.getFirstChildNode(node, 'identifier')
        const token = this.getFirstTokenFromCst(identifier)
        if (token) {
            const symbol = this.createDefinition('local_variable', token)
            this.getCurrentLocalVariableScope()?.set(symbol.normalizedName, symbol)
        }
        this.visitChildren(node)
    }

    private visitOracleProcedureArgument(node: CstNode): void {
        const identifier = this.getFirstChildNode(node, 'identifier')
        const token = this.getFirstTokenFromCst(identifier)
        if (token) {
            const symbol = this.createDefinition('local_variable', token)
            this.getCurrentLocalVariableScope()?.set(symbol.normalizedName, symbol)
        }
        this.visitChildren(node)
    }

    private visitOracleForStatement(node: CstNode): void {
        const identifier = this.getFirstChildNode(node, 'identifier')
        const token = this.getFirstTokenFromCst(identifier)
        if (token) {
            const symbol = this.createDefinition('local_variable', token)
            this.getCurrentLocalVariableScope()?.set(symbol.normalizedName, symbol)
        }
        this.visitChildren(node)
    }

    private visitCreateTableStatement(node: CstNode): void {
        const tableQName = this.getFirstChildNode(node, 'qualifiedName')
        this.visitChildren(node)
        // The CTAS source sees the preceding environment, not its new target.
        this.registerCreatedTableDefinition(tableQName)
    }

    private visitUpdateStatement(node: CstNode): void {
        this.pushAliasScope()
        try {
            this.registerTableNameReference(this.getFirstChildNode(node, 'tableName'))
            const aliasOptional = this.getFirstChildNode(node, 'aliasOptional')
            this.registerAliasDefinition(aliasOptional)
            this.visitChildren(node)
        } finally {
            this.popAliasScope()
        }
    }

    private visitDeleteStatement(node: CstNode): void {
        this.pushAliasScope()
        try {
            this.registerTableNameReference(this.getFirstChildNode(node, 'tableName'))
            const aliasOptional = this.getFirstChildNode(node, 'aliasOptional')
            this.registerAliasDefinition(aliasOptional)
            this.visitChildren(node)
        } finally {
            this.popAliasScope()
        }
    }

    private visitMergeStatement(node: CstNode): void {
        this.pushAliasScope()
        try {
            const tokens = this.getOrderedTokens(node)
            if (tokens.length === 0) {
                return
            }

            let scanIndex = tokens.findIndex(token => token.tokenType.name === 'Merge')
            if (scanIndex < 0) {
                return
            }

            scanIndex += 1
            if (tokens[scanIndex]?.tokenType.name === 'Into') {
                scanIndex += 1
            }

            const targetRef = this.parseQualifiedReferenceTokens(tokens, scanIndex)
            if (!targetRef) {
                return
            }

            this.registerMergeTableReference(targetRef.relationToken, targetRef.identifierCount)
            const targetAliasResult = this.parseAliasTokenAfterTableRef(tokens, targetRef.nextIndex)
            this.registerAliasDefinitionToken(targetAliasResult.aliasToken)

            const usingIndex = tokens.findIndex(
                (token, index) => index >= targetAliasResult.nextIndex && token.tokenType.name === 'Using'
            )
            if (usingIndex >= 0) {
                const sourceRef = this.parseQualifiedReferenceTokens(tokens, usingIndex + 1)
                if (sourceRef) {
                    this.registerMergeTableReference(sourceRef.relationToken, sourceRef.identifierCount)
                    const sourceAliasResult = this.parseAliasTokenAfterTableRef(tokens, sourceRef.nextIndex)
                    this.registerAliasDefinitionToken(sourceAliasResult.aliasToken)
                }
            }

            this.registerMergeQualifierReferences(tokens)
        } finally {
            this.popAliasScope()
        }
    }

    private visitDropStatement(node: CstNode): void {
        this.getChildNodes(node, 'dropTargetList').forEach(dropTargetListNode => {
            this.getChildNodes(dropTargetListNode, 'dropTarget').forEach(dropTargetNode => {
                const qualifiedNameNode = this.getFirstChildNode(dropTargetNode, 'qualifiedName')
                this.registerCreatedTableReferenceByQualifiedName(qualifiedNameNode)
                const identifiers = this.getQualifiedNameIdentifierTokensFromQualifiedNameNode(qualifiedNameNode)
                const target = identifiers[identifiers.length - 1]
                if (target) this.createdTables.delete(this.createdRelationKey(identifiers))
            })
        })
        this.visitChildren(node)
    }

    private visitTruncateStatement(node: CstNode): void {
        const qualifiedNameNode = this.getFirstChildNode(node, 'qualifiedName')
        this.registerCreatedTableReferenceByQualifiedName(qualifiedNameNode)
        this.visitChildren(node)
    }

    private visitTableSource(node: CstNode): void {
        this.bindTableSource(node, true)
        this.visitChildren(node)
    }

    private bindTableSource(node: CstNode, includeReference: boolean): void {
        const tableNameNode = this.getFirstChildNode(node, 'tableName')
        const aliasOptional = this.getFirstChildNode(node, 'aliasOptional')
        const aliasToken = this.getAliasToken(aliasOptional)
        this.registerAliasDefinitionToken(aliasToken)
        if (!tableNameNode) return
        const identifiers = this.getQualifiedNameIdentifierTokens(tableNameNode)
        const token = identifiers[identifiers.length - 1]
        if (!token) return
        const name = this.normalizeIdentifier(token)
        const symbol = (identifiers.length === 1 ? this.resolveCte(name) : undefined) ?? this.resolveCreatedTable(this.createdRelationKey(identifiers))
        if (!symbol) {
            // An unaliased physical relation exposes its table name as a qualifier.
            if (!aliasToken) this.exposedRelationNames.add(name)
            return
        }
        if (includeReference) this.addReference(symbol, token)
        if (!aliasToken) this.getCurrentAliasScope()?.set(name.toUpperCase(), symbol)
    }

    private visitColumnReference(node: CstNode): void {
        const tokens = getOrderedReferenceTokens(node)

        if (tokens.length === 2) {
            this.registerQualifierReference(tokens[0])
            return
        }
        if (tokens.length === 1) {
            const localVariable = this.resolveLocalVariable(this.normalizeIdentifier(tokens[0]))
            if (localVariable) {
                this.addReference(localVariable, tokens[0])
            }
        }
    }

    private visitStarExpression(node: CstNode): void {
        const qualifier = this.getFirstToken(node, 'Identifier')
            ?? this.getFirstTokenFromCst(this.getFirstChildNode(node, 'identifier'))
        if (qualifier) {
            this.registerQualifierReference(qualifier)
        }
    }

    private normalizeIdentifier(token: IToken): string {
        const text = token.image
        if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
            return text.slice(1, -1).replace(/""/g, '"')
        }
        if (text.length >= 2 && text.startsWith('[') && text.endsWith(']')) {
            return text.slice(1, -1).replace(/\]\]/g, ']')
        }
        return text
    }

    private getTokenEndOffset(token: IToken): number {
        const tokenStart = token.startOffset ?? 0
        if (token.endOffset !== undefined) {
            return token.endOffset + 1
        }
        return tokenStart + token.image.length
    }

    private createDefinition(kind: SqlRenameSymbolKind, token: IToken): SqlSymbolDefinition {
        const displayName = this.normalizeIdentifier(token)
        const symbol: SqlSymbolDefinition = {
            id: `${kind}:${this.nextSymbolId++}`,
            kind,
            normalizedName: displayName.toUpperCase(),
            displayName
        }

        this.definitions.set(symbol.id, symbol)
        this.occurrences.push({
            symbolId: symbol.id,
            kind,
            role: 'definition',
            startOffset: token.startOffset ?? 0,
            endOffset: this.getTokenEndOffset(token),
            text: token.image
        })

        return symbol
    }

    private addReference(symbol: SqlSymbolDefinition, token: IToken): void {
        this.occurrences.push({
            symbolId: symbol.id,
            kind: symbol.kind,
            role: 'reference',
            startOffset: token.startOffset ?? 0,
            endOffset: this.getTokenEndOffset(token),
            text: token.image
        })
    }

    private pushAliasScope(): void {
        this.aliasScopes.push(new Map())
        this.unresolvedAliasQualifiers.push([])
    }

    private pushLocalVariableScope(): void {
        this.localVariableScopes.push(new Map())
    }

    private popLocalVariableScope(): void {
        if (this.localVariableScopes.length > 0) {
            this.localVariableScopes.pop()
        }
    }

    private popAliasScope(): void {
        const aliasScope = this.aliasScopes[this.aliasScopes.length - 1]
        const unresolved = this.unresolvedAliasQualifiers[this.unresolvedAliasQualifiers.length - 1]
        if (aliasScope && unresolved) {
            unresolved.forEach(token => {
                const name = this.normalizeIdentifier(token);
                const match = this.resolveAlias(name) ?? this.resolveCte(name)
                if (match) {
                    this.addReference(match, token)
                }
            })
        }
        if (this.aliasScopes.length > 0) this.aliasScopes.pop()
        if (this.unresolvedAliasQualifiers.length > 0) this.unresolvedAliasQualifiers.pop()
    }

    private pushCteScope(): void {
        this.cteScopes.push(new Map())
    }

    private popCteScope(): void {
        if (this.cteScopes.length > 1) {
            this.cteScopes.pop()
        }
    }

    private getCurrentAliasScope(): Map<string, SqlSymbolDefinition> | undefined {
        return this.aliasScopes[this.aliasScopes.length - 1]
    }

    private getCurrentCteScope(): Map<string, SqlSymbolDefinition> {
        return this.cteScopes[this.cteScopes.length - 1]
    }

    private getCurrentLocalVariableScope(): Map<string, SqlSymbolDefinition> | undefined {
        return this.localVariableScopes[this.localVariableScopes.length - 1]
    }

    private resolveLocalVariable(name: string): SqlSymbolDefinition | undefined {
        const upperName = name.toUpperCase()
        for (let index = this.localVariableScopes.length - 1; index >= 0; index--) {
            const match = this.localVariableScopes[index].get(upperName)
            if (match) {
                return match
            }
        }
        return undefined
    }

    private resolveAlias(name: string): SqlSymbolDefinition | undefined {
        const upperName = name.toUpperCase()
        for (let i = this.aliasScopes.length - 1; i >= 0; i--) {
            const match = this.aliasScopes[i].get(upperName)
            if (match) {
                return match
            }
        }
        return undefined
    }

    private resolveCte(name: string): SqlSymbolDefinition | undefined {
        const upperName = name.toUpperCase()
        for (let i = this.cteScopes.length - 1; i >= 0; i--) {
            const match = this.cteScopes[i].get(upperName)
            if (match) {
                return match
            }
        }
        return undefined
    }

    private resolveCreatedTable(name: string): SqlSymbolDefinition | undefined {
        return this.createdTables.get(name.toUpperCase())
    }

    private createdRelationKey(tokens: IToken[]): string {
        return tokens.map(token => this.normalizeIdentifier(token).toUpperCase()).join('\u0000')
    }

    private getChildNodes(node: CstNode, key: string): CstNode[] {
        const value = node.children?.[key]
        if (!Array.isArray(value)) {
            return []
        }
        return value.filter((child): child is CstNode => isCstNode(child))
    }

    private getFirstChildNode(node: CstNode, key: string): CstNode | undefined {
        const value = node.children?.[key]
        if (!Array.isArray(value)) return undefined
        for (const child of value) {
            if (isCstNode(child)) return child
        }
        return undefined
    }

    private getFirstToken(node: CstNode, key: string): IToken | undefined {
        const value = node.children?.[key]
        if (!Array.isArray(value)) return undefined
        for (const child of value) {
            if (isToken(child)) return child
        }
        return undefined
    }

    private getOrderedTokens(node: CstNode): IToken[] {
        const tokens: IToken[] = []

        const visit = (current: CstNode): void => {
            const children = current.children ?? {}
            for (const key in children) {
                const value = children[key]
                if (!Array.isArray(value)) {
                    continue
                }

                for (let index = 0; index < value.length; index++) {
                    const child = value[index]
                    if (isToken(child)) {
                        tokens.push(child)
                        continue
                    }
                    if (isCstNode(child)) {
                        visit(child)
                    }
                }
            }
        }

        visit(node)
        return tokens.length > 1
            ? tokens.sort((a, b) => (a.startOffset ?? 0) - (b.startOffset ?? 0))
            : tokens
    }

    private getFirstTokenFromCst(node: CstNode | undefined): IToken | undefined {
        if (!node) {
            return undefined
        }

        const children = node.children ?? {}
        for (const key in children) {
            const value = children[key]
            if (!Array.isArray(value)) continue
            for (let index = 0; index < value.length; index++) {
                const child = value[index]
                if (isToken(child)) {
                    return child
                }
                if (isCstNode(child)) {
                    const nested = this.getFirstTokenFromCst(child)
                    if (nested) {
                        return nested
                    }
                }
            }
        }

        return undefined
    }

    private getQualifiedNameIdentifierTokensFromQualifiedNameNode(qualifiedNameNode: CstNode | undefined): IToken[] {
        if (!qualifiedNameNode) {
            return []
        }

        const identifierNodes = this.getChildNodes(qualifiedNameNode, 'identifier')
        const tokens: IToken[] = []
        for (const identifierNode of identifierNodes) {
            const token = this.getFirstTokenFromCst(identifierNode)
            if (token) tokens.push(token)
        }
        return tokens
    }

    private getQualifiedNameIdentifierTokens(tableNameNode: CstNode): IToken[] {
        const qualifiedNameNode = this.getFirstChildNode(tableNameNode, 'qualifiedName')
        return this.getQualifiedNameIdentifierTokensFromQualifiedNameNode(qualifiedNameNode)
    }

    private getAliasToken(aliasOptionalNode: CstNode | undefined): IToken | undefined {
        if (!aliasOptionalNode) {
            return undefined
        }
        const aliasNode = this.getFirstChildNode(aliasOptionalNode, 'alias')
        if (!aliasNode) {
            return undefined
        }
        return this.getFirstTokenFromCst(aliasNode)
    }

    private registerAliasDefinition(aliasOptionalNode: CstNode | undefined): void {
        this.registerAliasDefinitionToken(this.getAliasToken(aliasOptionalNode))
    }

    private registerAliasDefinitionToken(aliasToken: IToken | undefined): void {
        if (!aliasToken) {
            return
        }

        const aliasScope = this.getCurrentAliasScope()
        if (!aliasScope) {
            return
        }

        const normalizedName = this.normalizeIdentifier(aliasToken).toUpperCase()
        if (aliasScope.has(normalizedName)) {
            return
        }

        const symbol = this.createDefinition('table_alias', aliasToken)
        aliasScope.set(symbol.normalizedName, symbol)
    }

    private registerCreatedTableDefinition(qualifiedNameNode: CstNode | undefined): void {
        const identifierTokens = this.getQualifiedNameIdentifierTokensFromQualifiedNameNode(qualifiedNameNode)
        if (identifierTokens.length === 0) {
            return
        }

        const relationToken = identifierTokens[identifierTokens.length - 1]
        const symbol = this.createDefinition('table', relationToken)
        this.createdTables.set(this.createdRelationKey(identifierTokens), symbol)
    }

    private registerCreatedTableReferenceByQualifiedName(qualifiedNameNode: CstNode | undefined): void {
        const identifierTokens = this.getQualifiedNameIdentifierTokensFromQualifiedNameNode(qualifiedNameNode)
        if (identifierTokens.length === 0) {
            return
        }

        const relationToken = identifierTokens[identifierTokens.length - 1]
        const symbol = this.resolveCreatedTable(this.createdRelationKey(identifierTokens))
        if (symbol) {
            this.addReference(symbol, relationToken)
        }
    }

    private registerTableNameReference(tableNameNode: CstNode | undefined): void {
        if (!tableNameNode) {
            return
        }
        const qualifiedNameNode = this.getFirstChildNode(tableNameNode, 'qualifiedName')
        this.registerCreatedTableReferenceByQualifiedName(qualifiedNameNode)
    }

    private registerQualifierReference(qualifierToken: IToken): void {
        const qualifierName = this.normalizeIdentifier(qualifierToken)

        const aliasSymbol = this.getCurrentAliasScope()?.get(qualifierName.toUpperCase())
        if (aliasSymbol) {
            this.addReference(aliasSymbol, qualifierToken)
            return
        }

        // FROM declarations may occur later in a SELECT. Delay parent/CTE
        // lookup until this scope has collected all local aliases.
        const unresolvedScope = this.unresolvedAliasQualifiers[this.unresolvedAliasQualifiers.length - 1]
        if (unresolvedScope) {
            unresolvedScope.push(qualifierToken)
        }
    }

    private registerMergeQualifierReferences(tokens: IToken[]): void {
        for (let index = 0; index < tokens.length - 1; index++) {
            const qualifierToken = tokens[index]
            const nextToken = tokens[index + 1]
            if (!this.isIdentifierTokenName(qualifierToken.tokenType.name) || nextToken.tokenType.name !== 'Dot') {
                continue
            }

            this.registerQualifierReference(qualifierToken)
        }
    }

    private registerMergeTableReference(relationToken: IToken, identifierCount: number): void {
        const relationName = this.normalizeIdentifier(relationToken)
        const createdTable = identifierCount === 1 ? this.resolveCreatedTable(relationName) : undefined
        if (createdTable) {
            this.addReference(createdTable, relationToken)
            return
        }

        if (identifierCount !== 1) {
            return
        }

        const cteSymbol = this.resolveCte(relationName)
        if (cteSymbol) {
            this.addReference(cteSymbol, relationToken)
        }
    }

    private parseQualifiedReferenceTokens(
        tokens: IToken[],
        startIndex: number
    ): { relationToken: IToken; nextIndex: number; identifierCount: number } | undefined {
        const firstToken = tokens[startIndex]
        if (!this.isIdentifierTokenName(firstToken?.tokenType.name)) {
            return undefined
        }

        const identifierTokens: IToken[] = [firstToken]
        let index = startIndex + 1
        while (index < tokens.length && tokens[index].tokenType.name === 'Dot') {
            index += 1

            if (index < tokens.length && tokens[index].tokenType.name === 'Dot') {
                index += 1
            }

            if (!this.isIdentifierTokenName(tokens[index]?.tokenType.name)) {
                break
            }

            identifierTokens.push(tokens[index])
            index += 1
        }

        return {
            relationToken: identifierTokens[identifierTokens.length - 1],
            nextIndex: index,
            identifierCount: identifierTokens.length
        }
    }

    private parseAliasTokenAfterTableRef(
        tokens: IToken[],
        startIndex: number
    ): { aliasToken?: IToken; nextIndex: number } {
        let index = startIndex
        if (tokens[index]?.tokenType.name === 'As') {
            index += 1
        }

        const aliasToken = tokens[index]
        if (!this.isIdentifierTokenName(aliasToken?.tokenType.name) || this.isMergeAliasBoundaryToken(aliasToken)) {
            return { nextIndex: index }
        }

        return {
            aliasToken,
            nextIndex: index + 1
        }
    }

    private isMergeAliasBoundaryToken(token: IToken | undefined): boolean {
        if (!token) {
            return true
        }

        const boundaryTokenNames = new Set([
            'Using',
            'On',
            'When',
            'Where',
            'Set',
            'Values',
            'Join',
            'Inner',
            'Left',
            'Right',
            'Full',
            'Cross',
            'Natural',
            'Group',
            'Order',
            'Having',
            'Limit',
            'Union',
            'Intersect',
            'Except',
            'MinusSet',
            'Semicolon',
            'Comma',
            'RParen'
        ])

        return boundaryTokenNames.has(token.tokenType.name)
    }

    private isIdentifierTokenName(tokenName: string | undefined): boolean {
        return tokenName === 'Identifier' || tokenName === 'QuotedIdentifier'
    }
}

function toExternalOccurrence(occurrence: SqlRenameOccurrenceInternal): SqlRenameOccurrence {
    const { kind, role, startOffset, endOffset, text } = occurrence
    return { kind, role, startOffset, endOffset, text }
}

function collectUsagesFromCollector(collector: SqlSymbolCollector): SqlSymbolUsage[] {
    const occurrences = collector.getOccurrences()
    const definitions = collector.getDefinitions()
    const occurrencesBySymbol = new Map<string, SqlRenameOccurrence[]>()

    for (const occurrence of occurrences) {
        let symbolOccurrences = occurrencesBySymbol.get(occurrence.symbolId)
        if (!symbolOccurrences) {
            symbolOccurrences = []
            occurrencesBySymbol.set(occurrence.symbolId, symbolOccurrences)
        }
        symbolOccurrences.push(toExternalOccurrence(occurrence))
    }

    return definitions.map(definition => ({
        kind: definition.kind,
        name: definition.displayName,
        occurrences: occurrencesBySymbol.get(definition.id) ?? []
    }))
}

export function collectSqlSymbolUsagesFromCst(cst: CstNode): SqlSymbolUsage[] {
    const collector = new SqlSymbolCollector()
    collector.collect(cst)
    return collectUsagesFromCollector(collector)
}

export function collectSqlSymbolUsages(sql: string): SqlSymbolUsage[] {
    const parseResult = parseNetezzaSqlStatements({ sql })
    if (
        parseResult.lexResult.errors.length > 0
        || !parseResult.cst
        || parseResult.actionableParserErrors.length > 0
    ) {
        return []
    }

    return collectSqlSymbolUsagesFromCst(parseResult.cst)
}

export function resolveSqlRenameSymbol(
    sql: string,
    offset: number,
    parseResult?: Pick<NetezzaSqlParseResult, 'cst' | 'lexResult' | 'actionableParserErrors'>
): SqlRenameResolution | undefined {
    if (offset < 0 || offset > sql.length) {
        return undefined
    }

    const resolvedParseResult = parseResult ?? parseNetezzaSqlStatements({ sql })
    if (
        resolvedParseResult.lexResult.errors.length > 0
        || !resolvedParseResult.cst
        || resolvedParseResult.actionableParserErrors.length > 0
    ) {
        return undefined
    }

    const collector = new SqlSymbolCollector()
    collector.collect(resolvedParseResult.cst)

    const occurrences = collector.getOccurrences()
    const target =
        occurrences.find(occurrence => offset >= occurrence.startOffset && offset < occurrence.endOffset)
        ?? (offset > 0
            ? occurrences.find(occurrence => offset - 1 >= occurrence.startOffset && offset - 1 < occurrence.endOffset)
            : undefined)
    if (!target) {
        return undefined
    }

    const symbolOccurrences = occurrences.filter(occurrence => occurrence.symbolId === target.symbolId)
    if (symbolOccurrences.length === 0) {
        return undefined
    }

    return {
        kind: target.kind,
        name: collector.getSymbolDisplayName(target.symbolId) ?? target.text,
        target: toExternalOccurrence(target),
        occurrences: symbolOccurrences.map(toExternalOccurrence),
        otherDefinitionNames: collector.getDefinitions().filter(definition => definition.id !== target.symbolId).map(definition => definition.displayName),
        exposedRelationNames: Array.from(collector.exposedRelationNames)
    }
}
