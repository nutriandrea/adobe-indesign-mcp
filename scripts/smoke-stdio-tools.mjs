/**
 * Starts the built server over stdio, performs the MCP handshake and lists the
 * tools. It does not need InDesign or a Windows host, so it runs in CI on any
 * platform. It catches a broken entry point, a server that fails to start, and
 * a tool registry that lists duplicate or malformed names.
 *
 *   npm run build && npm run smoke:stdio
 *
 * Run it from the repository root. It exits 1 with the reason on any failure.
 */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const entry = join(root, 'dist', 'index.js');
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS ?? 20000);
// A port unlikely to be in use, so the smoke run never fights a real InDesign bridge.
const BRIDGE_PORT = String(process.env.SMOKE_BRIDGE_PORT ?? 8199);
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

function fail(message) {
  console.error(`smoke:stdio FAILED: ${message}`);
  process.exit(1);
}

const child = spawn(process.execPath, [entry], {
  cwd: root,
  env: { ...process.env, BRIDGE_PORT, COM_BRIDGE_ENABLED: 'false' },
  stdio: ['pipe', 'pipe', 'pipe'],
});

let stderr = '';
child.stderr.on('data', (chunk) => {
  stderr += String(chunk);
});

const waiters = new Map();
let buffer = '';
child.stdout.on('data', (chunk) => {
  buffer += String(chunk);
  let newline;
  while ((newline = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue; // not protocol traffic
    }
    if (message.id !== undefined && waiters.has(message.id)) {
      waiters.get(message.id)(message);
      waiters.delete(message.id);
    }
  }
});

child.on('exit', (code) => {
  if (waiters.size > 0) {
    fail(`server exited with code ${code} before answering. stderr:\n${stderr.trim()}`);
  }
});

function request(id, method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiters.delete(id);
      reject(new Error(`no response to ${method} within ${TIMEOUT_MS} ms. stderr:\n${stderr.trim()}`));
    }, TIMEOUT_MS);
    waiters.set(id, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

function notify(method, params) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
}

async function main() {
  const init = await request(1, 'initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'smoke-stdio', version: '0.0.0' },
  });
  if (init.error) fail(`initialize returned an error: ${JSON.stringify(init.error)}`);
  if (!init.result?.serverInfo?.name) fail('initialize result has no serverInfo.name');
  notify('notifications/initialized', {});

  const listed = await request(2, 'tools/list', {});
  if (listed.error) fail(`tools/list returned an error: ${JSON.stringify(listed.error)}`);
  const tools = listed.result?.tools;
  if (!Array.isArray(tools) || tools.length === 0) fail('tools/list returned no tools');

  const seen = new Set();
  for (const tool of tools) {
    if (!TOOL_NAME.test(tool.name)) fail(`tool name is not valid: ${JSON.stringify(tool.name)}`);
    if (seen.has(tool.name)) fail(`duplicate tool name: ${tool.name}`);
    seen.add(tool.name);
    if (!tool.inputSchema || typeof tool.inputSchema !== 'object') {
      fail(`tool ${tool.name} has no inputSchema`);
    }
  }

  console.log(
    `smoke:stdio OK: ${init.result.serverInfo.name} ${init.result.serverInfo.version ?? ''} ` +
      `lists ${tools.length} tools with unique, valid names`,
  );
}

main()
  .catch((err) => fail(err.message))
  .finally(() => {
    child.kill();
  });
