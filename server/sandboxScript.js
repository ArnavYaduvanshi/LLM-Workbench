// Builds the sandbox Worker script served at /sandbox-worker.js.
// It is a real script URL (not a Blob), so the browser applies the CSP header sent with it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sandboxDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'client', 'src', 'sandbox');

// default-src 'none': no fetch, XHR, WebSocket, EventSource or nested workers can connect.
// script-src 'unsafe-eval' with no sources: new Function is allowed (the harness needs it),
// but no script can be loaded from anywhere, which blocks import() and importScripts.
export const SANDBOX_CSP = "default-src 'none'; script-src 'unsafe-eval'";

export function buildSandboxScript() {
  const harness = fs.readFileSync(path.join(sandboxDir, 'harness.js'), 'utf8');
  const main = fs.readFileSync(path.join(sandboxDir, 'worker-main.js'), 'utf8');
  // Classic Worker scripts cannot use "export", so the prefixes are removed. Wrapping
  // everything in one function keeps every harness name out of the global scope.
  return `'use strict';\n(() => {\n${harness.replace(/^export /gm, '')}\n${main}\n})();\n`;
}
