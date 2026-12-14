import { LintSeverity, type LintRule } from '@justybase/sql-core/quality';
import {
	createDeleteFromPattern,
	createDeleteWithoutWhereRule,
	createKeywordRule,
	createSelectStarRule,
	createStatementEndScanner,
	createUpdateSetPattern,
	createUpdateWithoutWhereRule,
} from '@justybase/sql-core/quality';

const statementEnd = createStatementEndScanner();

// MySQL identifiers may be backtick-quoted; the shared pattern covers
// double-quoted and bare forms, so extend it with the backtick alternative.
const mysqlIdentifier = '(?:`[^`]+`|"[^"]+"|[A-Za-z_][\\w$]*)';
const identifier = `(?:${mysqlIdentifier})(?:\\s*\\.\\s*(?:${mysqlIdentifier})){0,2}`;

export const ruleMYQ001: LintRule = createSelectStarRule({
	id: 'MYQ001',
	name: 'Select Star',
	description:
		'Avoid SELECT * in production MySQL queries when a stable projection is possible.',
	defaultSeverity: LintSeverity.Warning,
	selectStarPattern: /\bSELECT\s+\*/gi,
});

export const ruleMYQ002: LintRule = createDeleteWithoutWhereRule({
	id: 'MYQ002',
	name: 'Delete Without Where',
	description: 'DELETE without WHERE removes every row in the target table.',
	defaultSeverity: LintSeverity.Error,
	statementEnd,
	targetPattern: createDeleteFromPattern(identifier),
});

export const ruleMYQ003: LintRule = createUpdateWithoutWhereRule({
	id: 'MYQ003',
	name: 'Update Without Where',
	description: 'UPDATE without WHERE changes every row in the target table.',
	defaultSeverity: LintSeverity.Error,
	statementEnd,
	targetPattern: createUpdateSetPattern(identifier),
});

export const ruleMYQ004: LintRule = createKeywordRule({
	id: 'MYQ004',
	name: 'Comparison With NULL',
	description:
		'Comparing with NULL using =, <>, !=, >= or <= is always UNKNOWN in MySQL, so the predicate can never be true. Use IS NULL or IS NOT NULL instead.',
	defaultSeverity: LintSeverity.Warning,
	keywordPattern: /(?:(?:<>|!=|>=|<=|=)\s*NULL\b|\bNULL\s*(?:<>|!=|>=|<=|=))/gi,
});

export const mysqlSqlQualityRules: readonly LintRule[] = [
	ruleMYQ001,
	ruleMYQ002,
	ruleMYQ003,
	ruleMYQ004,
];
