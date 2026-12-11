import { CstNode, type IToken } from "chevrotain";

export function isCstNode(value: unknown): value is CstNode {
  return typeof value === "object" && value !== null && "name" in value && "children" in value;
}

export function isToken(value: unknown): value is IToken {
  return typeof value === "object" && value !== null && "image" in value && "tokenType" in value;
}

const DEFAULT_IGNORED_KEYS: ReadonlySet<string> = new Set(["Dot"]);
const EMPTY_IGNORED_KEYS: ReadonlySet<string> = new Set();

function compareTokenStartOffset(a: IToken, b: IToken): number {
  return (a.startOffset ?? 0) - (b.startOffset ?? 0);
}

export function collectOrderedReferenceTokens(
  nodeOrChildren: CstNode | Record<string, unknown>,
  tokens: IToken[],
  ignoredKeys: ReadonlySet<string> = DEFAULT_IGNORED_KEYS,
): void {
  const children = "children" in nodeOrChildren && nodeOrChildren.children
    ? nodeOrChildren.children
    : nodeOrChildren;
  for (const key in children) {
    const isIgnored =
      ignoredKeys === DEFAULT_IGNORED_KEYS ? key === "Dot" : ignoredKeys.has(key);
    if (isIgnored) continue;
    const value = (children as Record<string, unknown>)[key];
    if (!Array.isArray(value)) continue;
    for (let index = 0; index < value.length; index += 1) {
      const child = value[index];
      if (isToken(child)) {
        // Inline of hasUnavailableTokenLocation(child.startOffset): a token
        // is skipped only when its offset is defined but not finite/non-negative.
        const startOffset = child.startOffset;
        if (startOffset === undefined || (Number.isFinite(startOffset) && startOffset >= 0)) {
          tokens.push(child);
        } else if (isCstNode(child)) {
          collectOrderedReferenceTokens(child, tokens, ignoredKeys);
        }
      }
      else if (isCstNode(child)) collectOrderedReferenceTokens(child, tokens, ignoredKeys);
    }
  }
}

export function getOrderedReferenceTokens(
  nodeOrChildren: CstNode | Record<string, unknown>,
  ignoredKeys?: ReadonlySet<string>,
): IToken[] {
  const tokens: IToken[] = [];
  collectOrderedReferenceTokens(nodeOrChildren, tokens, ignoredKeys);
  return tokens.length > 1
    ? tokens.sort(compareTokenStartOffset)
    : tokens;
}

export function getOrderedCstTokens(
  nodeOrChildren: CstNode | Record<string, unknown>,
): IToken[] {
  return getOrderedReferenceTokens(nodeOrChildren, EMPTY_IGNORED_KEYS);
}
