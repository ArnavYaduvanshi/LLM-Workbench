// Test harness: loads a file map of CommonJS modules, runs tests against it, and
// sorts failures into categories. It is shared by:
//   - the browser sandbox Worker (served by the server at /sandbox-worker.js), and
//   - the Node test runner, which only runs our own trusted task files.
//
// Rules for this file: no imports and no host APIs, and every export is written as
// "export function ..." / "export const ..." / "export class ...". The server turns this
// file into a classic Worker script by removing the "export " prefixes.

// Globals removed inside the Worker before any untrusted code runs.
// Worker / SharedWorker: a nested worker would start with a fresh fetch.
// postMessage: generated code must not be able to post a fake "passed" result.
export const BLOCKED_GLOBALS = [
  'fetch', 'XMLHttpRequest', 'WebSocket', 'importScripts', 'EventSource',
  'WebTransport', 'Worker', 'SharedWorker', 'BroadcastChannel', 'postMessage',
];

export const MAX_LOG_CHARS = 4096;

// Remove each name from the scope AND from every object on its prototype chain:
// fetch lives on WorkerGlobalScope.prototype, so deleting self.fetch alone is not enough.
// Returns the names that are still reachable (the caller must refuse to run if any are).
export function lockdown(scope, names = BLOCKED_GLOBALS) {
  const hasOwn = Object.prototype.hasOwnProperty;
  for (const name of names) {
    for (let obj = scope; obj; obj = Object.getPrototypeOf(obj)) {
      if (!hasOwn.call(obj, name)) continue;
      try {
        delete obj[name];
      } catch {
        // fall through to the overwrite below
      }
      if (hasOwn.call(obj, name)) {
        try {
          Object.defineProperty(obj, name, { value: undefined, writable: false, configurable: false });
        } catch {
          // reported as a leftover below
        }
      }
    }
  }
  return names.filter((name) => scope[name] !== undefined);
}

// Captured once, so code under test cannot change how assertions compare values
// by overwriting these builtins (best effort: it shares the same JavaScript realm).
const objectIs = Object.is;
const objectKeys = Object.keys;
const isArray = Array.isArray;
const hasOwnProp = Object.prototype.hasOwnProperty;
const toJson = JSON.stringify;

export function deepEqual(a, b) {
  if (objectIs(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (isArray(a) !== isArray(b)) return false;
  const keysA = objectKeys(a);
  const keysB = objectKeys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!hasOwnProp.call(b, key) || !deepEqual(a[key], b[key])) return false;
  }
  return true;
}

function show(value) {
  try {
    return toJson(value) ?? String(value);
  } catch {
    return String(value);
  }
}

// A failed assertion means wrong output; any other error is a runtime error.
export class AssertionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AssertionError';
  }
}

export const assert = {
  ok(value, message) {
    if (!value) throw new AssertionError(message || `expected a truthy value, got ${show(value)}`);
  },
  equal(actual, expected, message) {
    if (!objectIs(actual, expected)) throw new AssertionError(message || `expected ${show(expected)}, got ${show(actual)}`);
  },
  deepEqual(actual, expected, message) {
    if (!deepEqual(actual, expected)) throw new AssertionError(message || `expected ${show(expected)}, got ${show(actual)}`);
  },
};

// --- tiny CommonJS loader over the file map ---

function resolvePath(fromDir, request) {
  const parts = request.startsWith('/') ? [] : fromDir.split('/').filter(Boolean);
  for (const segment of request.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') parts.pop();
    else parts.push(segment);
  }
  return parts.join('/');
}

const dirOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

// Compile every .js file before running anything. A SyntaxError here is a syntax error
// in the code; a SyntaxError thrown later (e.g. by JSON.parse) is a runtime error.
function compileFiles(files) {
  const compiled = {};
  for (const [path, source] of Object.entries(files)) {
    if (!path.endsWith('.js')) continue;
    try {
      compiled[resolvePath('', path)] = new Function('module', 'exports', 'require', source);
    } catch (err) {
      return { error: `${path}: ${err?.name}: ${err?.message}`, category: err instanceof SyntaxError ? 'syntax_error' : 'runtime_error' };
    }
  }
  return { compiled };
}

// Each test gets a fresh module cache, so module-level state cannot leak between tests.
function makeRequire(compiled, cache, fromDir) {
  return function require(request) {
    const path = resolvePath(fromDir, request.endsWith('.js') ? request : `${request}.js`);
    if (cache.has(path)) return cache.get(path).exports;
    const factory = compiled[path];
    if (!factory) throw new Error(`Cannot find module '${request}'`);
    const module = { exports: {} };
    cache.set(path, module);
    factory(module, module.exports, makeRequire(compiled, cache, dirOf(path)));
    return module.exports;
  };
}

function captureConsole(target) {
  let logs = '';
  const levels = ['log', 'info', 'warn', 'error', 'debug'];
  const original = {};
  for (const level of levels) {
    original[level] = target[level];
    target[level] = (...args) => {
      if (logs.length < MAX_LOG_CHARS) logs += args.map((a) => (typeof a === 'string' ? a : show(a))).join(' ') + '\n';
    };
  }
  return {
    text: () => logs.slice(0, MAX_LOG_CHARS),
    restore: () => levels.forEach((level) => (target[level] = original[level])),
  };
}

const describeError = (err) => (err instanceof Error ? `${err.name}: ${err.message}` : `thrown: ${show(err)}`);

// job: { files: { "path.js": "source" }, tests: [{ name, code }] }
// Test code may use require(...) and assert, and may await.
// Returns { passed, category, results: [{ name, ok, error }], logs, error? }.
// category is null on a pass, else syntax_error, runtime_error or wrong_output.
// (timeout is decided by the runner, which kills the Worker.)
export async function runTests({ files, tests }) {
  const { compiled, error, category } = compileFiles(files);
  if (error) return { passed: false, category, results: [], logs: '', error };

  const capture = captureConsole(globalThis.console);
  const results = [];
  try {
    for (const test of tests) {
      try {
        const body = new Function('require', 'assert', `return (async () => {\n${test.code}\n})();`);
        await body(makeRequire(compiled, new Map(), ''), assert);
        results.push({ name: test.name, ok: true, error: null });
      } catch (err) {
        const kind = err instanceof AssertionError ? 'wrong_output' : 'runtime_error';
        results.push({ name: test.name, ok: false, error: describeError(err), category: kind });
      }
    }
  } finally {
    capture.restore();
  }

  const failures = results.filter((r) => !r.ok);
  const overall = failures.length === 0 ? null
    : failures.some((f) => f.category === 'runtime_error') ? 'runtime_error' : 'wrong_output';
  return { passed: failures.length === 0, category: overall, results, logs: capture.text() };
}
