import { LintSeverity, type LintRule } from '@justybase/sql-core/quality';
import {
	createDeleteFromPattern,
	createDeleteWithoutWhereRule,
	createIdentifierPattern,
	createKeywordRule,
	createSelectStarRule,
	createStatementEndScanner,
	createUpdateSetPattern,
	createUpdateWithoutWhereRule,
} from '@justybase/sql-core/quality';

const statementEnd = createStatementEndScanner({ dollarQuoted: true });
const identifier = createIdentifierPattern();

export const rulePGQ001: LintRule = createSelectStarRule({
	id: 'PGQ001',
	name: 'Select Star',
	description:
		'Avoid SELECT * in production PostgreSQL queries when a stable projection is possible.',
	defaultSeverity: LintSeverity.Warning,
	selectStarPattern: /\bSELECT\s+\*/gi,
});

export const rulePGQ002: LintRule = createDeleteWithoutWhereRule({
	id: 'PGQ002',
	name: 'Delete Without Where',
	description: 'DELETE without WHERE removes every row in the target table.',
	defaultSeverity: LintSeverity.Error,
	statementEnd,
	targetPattern: createDeleteFromPattern(identifier),
});

export const rulePGQ003: LintRule = createUpdateWithoutWhereRule({
	id: 'PGQ003',
	name: 'Update Without Where',
	description: 'UPDATE without WHERE changes every row in the target table.',
	defaultSeverity: LintSeverity.Error,
	statementEnd,
	targetPattern: createUpdateSetPattern(identifier),
});

export const rulePGQ004: LintRule = createKeywordRule({
	id: 'PGQ004',
	name: 'Comparison With NULL',
	description:
		'Comparing with NULL using =, <>, !=, >= or <= is always UNKNOWN in PostgreSQL, so the predicate can never be true. Use IS NULL or IS NOT NULL instead.',
	defaultSeverity: LintSeverity.Warning,
	keywordPattern: /(?:(?:<>|!=|>=|<=|=)\s*NULL\b|\bNULL\s*(?:<>|!=|>=|<=|=))/gi,
});

export const postgresqlSqlQualityRules: readonly LintRule[] = [
	rulePGQ001,
	rulePGQ002,
	rulePGQ003,
	rulePGQ004,
];
