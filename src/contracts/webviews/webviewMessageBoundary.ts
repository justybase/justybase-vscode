/**
 * Host-side boundary guards for messages received from webviews.
 *
 * Webview DOMs are untrusted senders. Every host listener must first prove the
 * payload is a plain record with a string discriminant before dispatching it.
 * The guards are intentionally narrow: they do not coerce values, and they
 * reject own `__proto__` keys and non-plain prototypes.
 */

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isWebviewMessageRecord(value: unknown): value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
        return false;
    }
    if (Object.prototype.hasOwnProperty.call(value, '__proto__')) {
        return false;
    }
    return true;
}

/** Narrow a message whose dispatch key is `command`. */
export function isWebviewCommandMessage<T extends { command: string }>(value: unknown): value is T {
    return isWebviewMessageRecord(value)
        && typeof value.command === 'string'
        && value.command.trim().length > 0
        && !FORBIDDEN_KEYS.has(value.command.trim());
}

/** Narrow a message whose dispatch key is `type`. */
export function isWebviewTypeMessage<T extends { type: string }>(value: unknown): value is T {
    return isWebviewMessageRecord(value)
        && typeof value.type === 'string'
        && value.type.trim().length > 0
        && !FORBIDDEN_KEYS.has(value.type.trim());
}

export function isWebviewString(value: unknown): value is string {
    return typeof value === 'string';
}

/** Read an optional bounded string field without coercing non-string values. */
export function readWebviewString(
    record: Record<string, unknown>,
    key: string,
    maxLength = Number.POSITIVE_INFINITY,
): string | undefined {
    if (!Object.prototype.hasOwnProperty.call(record, key)) {
        return undefined;
    }
    const value = record[key];
    if (typeof value !== 'string' || value.length > maxLength) {
        return undefined;
    }
    return value;
}

export function readWebviewBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
    if (!Object.prototype.hasOwnProperty.call(record, key)) {
        return undefined;
    }
    const value = record[key];
    return typeof value === 'boolean' ? value : undefined;
}

export function readWebviewFiniteNumber(record: Record<string, unknown>, key: string): number | undefined {
    if (!Object.prototype.hasOwnProperty.call(record, key)) {
        return undefined;
    }
    const value = record[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
