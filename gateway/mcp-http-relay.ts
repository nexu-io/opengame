import readline from 'node:readline';
import { RuntimeEnv, runtimeEnv } from '../shared/runtime-env.ts';

const mcpUrl = runtimeEnv.raw('mcpUrl');
const mcpToken = runtimeEnv.raw('mcpToken');
const callerSurface = (process.env.OPENGAME_CALLER_SURFACE || process.env.OPENMOTION_CALLER_SURFACE || '').trim();

if (!mcpUrl || !mcpToken) {
  process.stderr.write(`mcp-http-relay requires ${RuntimeEnv.nameOf('mcpUrl')} and ${RuntimeEnv.nameOf('mcpToken')}\n`);
  process.exit(1);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let queue: Promise<void> = Promise.resolve();

function writeRpcError(id: unknown, code: number, message: string) {
  if (id === undefined) return;
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

async function forwardLine(line: string) {
  let payload: any;
  try {
    payload = JSON.parse(line);
  } catch {
    return;
  }
  const hasId = payload && typeof payload === 'object' && payload.id !== undefined;
  try {
    const res = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${mcpToken}`,
        ...(callerSurface ? { 'X-OpenGame-Caller-Surface': callerSurface } : {}),
      },
      body: JSON.stringify(payload),
    });
    if (res.status === 202 || !hasId) {
      return;
    }
    const text = await res.text();
    if (!res.ok) {
      writeRpcError(payload.id, -32603, text || `MCP HTTP ${res.status}`);
      return;
    }
    if (!text.trim()) return;
    const parsed = JSON.parse(text);
    process.stdout.write(JSON.stringify(parsed) + '\n');
  } catch (error) {
    writeRpcError(payload?.id, -32603, error instanceof Error ? error.message : 'MCP relay request failed');
  }
}

rl.on('line', line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  queue = queue.then(() => forwardLine(trimmed));
});

rl.on('close', () => {
  void queue.then(() => process.exit(0));
});
