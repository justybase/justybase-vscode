/**
 * Formats a displayed cell value as a SQL literal for `insertCellContent`.
 *
 * The grid can usually provide an exact `sqlText`; this fallback is used by
 * legacy/host paths that only have the formatted display value and the column
 * type. Keeping it in one place prevents the shared results panel and the
 * notebook Full Grid from drifting apart.
 */
export function formatLegacyInsertCellContent(text: string, dataType?: string): string {
    const normalizedText = text ?? '';
    const lowerDataType = dataType?.toLowerCase() || '';
    const isNumericType = lowerDataType.includes('int')
        || lowerDataType.includes('numeric')
        || lowerDataType.includes('decimal')
        || lowerDataType.includes('float')
        || lowerDataType.includes('double')
        || lowerDataType.includes('real')
        || lowerDataType.includes('number');
    const isBoolean = /^(true|false)$/i.test(normalizedText.trim());
    const normalizedNumericText = normalizedText.replace(/\s+/g, '');
    const isNumericValue = /^[-+]?\d+(?:\.\d+)?$/.test(normalizedNumericText);

    if (isBoolean) {
        return normalizedText.trim().toUpperCase();
    }

    if (isNumericType && isNumericValue) {
        return normalizedNumericText;
    }

    return `'${normalizedText.replace(/'/g, "''")}'`;
}
