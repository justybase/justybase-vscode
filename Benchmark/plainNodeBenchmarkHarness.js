/**
 * Shared plain-Node harness for benchmark runners.
 *
 * Benchmark suites used to run under Jest/Babel, which measures transform
 * and module-registry overhead on top of the work under test (the parser
 * suite documented 4-5x inflated medians before it moved to plain Node).
 * This harness lets a `node Benchmark/<suite>Benchmark.js` process load the
 * real TypeScript sources exactly once at startup; every timed iteration
 * then runs compiled code with no Jest, Babel, or per-iteration transform
 * overhead, matching the parser and LSP-pipeline runners.
 *
 * Require this module before requiring any TypeScript source. It installs:
 * - tsconfig path-alias resolution (`@core/*`, `@sql-core/*`, ...) to the
 *   TypeScript sources, which tsx does not expand for these CJS modules;
 * - the `vscode` test mock used by the Jest benchmark config, for suites
 *   whose subjects import the VS Code API surface;
 * - direct entry-file resolution for the ESM-only `@chevrotain/*` packages,
 *   whose exports map has no require/default condition.
 */
"use strict";

const fs = require("fs");
const Module = require("module");
const path = require("path");

const repoRoot = path.resolve(__dirname, "..");

// The shared `vscode` mock is written against Jest's global `jest` object.
// Provide the small subset it needs (jest.fn / jest.spyOn) so the mock can
// load in plain Node; benchmark runners do not rely on mock assertions.
if (global.jest === undefined) {
  const createMockFunction = (implementation) => {
    let impl = typeof implementation === "function" ? implementation : () => undefined;
    const mockFn = function (...args) {
      mockFn.mock.calls.push(args);
      return impl.apply(this, args);
    };
    mockFn.mock = { calls: [] };
    mockFn.mockImplementation = (next) => {
      impl = next;
      return mockFn;
    };
    mockFn.mockReturnValue = (value) => {
      impl = () => value;
      return mockFn;
    };
    mockFn.mockResolvedValue = (value) => {
      impl = () => Promise.resolve(value);
      return mockFn;
    };
    mockFn.mockRejectedValue = (error) => {
      impl = () => Promise.reject(error);
      return mockFn;
    };
    return mockFn;
  };
  global.jest = {
    fn: createMockFunction,
    spyOn: (target, method) => {
      const original = target[method];
      const spy = createMockFunction(function (...args) {
        return original.apply(this, args);
      });
      spy.mockRestore = () => {
        target[method] = original;
      };
      target[method] = spy;
      return spy;
    },
  };
}

const tsconfig = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "tsconfig.json"), "utf8"),
);
const pathAliases = tsconfig.compilerOptions.paths ?? {};

function resolveAlias(request) {
  for (const [pattern, targets] of Object.entries(pathAliases)) {
    const target = targets[0];
    if (pattern.includes("*")) {
      const [prefix, suffix] = pattern.split("*");
      if (request.startsWith(prefix) && request.endsWith(suffix)) {
        const middle = request.slice(
          prefix.length,
          request.length - suffix.length,
        );
        return path.join(repoRoot, target.replace("*", middle));
      }
    } else if (request === pattern) {
      return path.join(repoRoot, target);
    }
  }
  return undefined;
}

const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "vscode") {
    return path.join(repoRoot, "src/__tests__/__mocks__/vscode.ts");
  }
  const chevrotainPackage = /^@chevrotain\/(.+)$/.exec(request);
  if (chevrotainPackage) {
    const entry = path.join(
      repoRoot,
      "node_modules/@chevrotain",
      chevrotainPackage[1],
      "lib/src/api.js",
    );
    if (fs.existsSync(entry)) {
      return entry;
    }
  }
  const alias = resolveAlias(request);
  if (alias) {
    return originalResolveFilename.call(this, alias, parent, isMain, options);
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

require("tsx/cjs");

module.exports = { repoRoot };
