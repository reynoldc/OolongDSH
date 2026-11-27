#!/usr/bin/env node
/**
 * Dependency-free, newline-delimited MCP JSON-RPC fixture (never spawns or uses a network).
 * CLI: node fake-server.mjs --target A|B --log <absolute path> [--gate-file <path>]
 * Calls accept { tag?, target?, operation?: 'read'|'write'|'hold'|'fail', delayMs?: 0..5000 }.
 * operation defaults to read. A hold polls an optional gate file until it exists, or
 * completes after delayMs (default 5000 with a gate, otherwise 1000). delayMs: 0 is immediate.
 * Calls dispatch on the next event-loop turn: cancellation before dispatch suppresses
 * a write; cancellation after dispatch cannot undo an already counted write.
 * Cancelled requests have no wire response, but do have a suppressed-response log entry.
 * Logs append UTF-8 JSONL; every entry has seq, time, pid, target, id and method.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

function parseOptions(argv) {
  const options = {};
  const allowed = new Set(['--target', '--log', '--gate-file']);
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!allowed.has(flag) || value === undefined || value.startsWith('--')) {
      throw new Error('Usage: --target A|B --log <absolute path> [--gate-file <path>]');
    }
    if (Object.hasOwn(options, flag)) throw new Error(`Duplicate option: ${flag}`);
    options[flag] = value;
  }
  if (!['A', 'B'].includes(options['--target'])) throw new Error('--target must be A or B');
  if (!options['--log'] || !path.isAbsolute(options['--log'])) {
    throw new Error('--log must be an absolute path in an existing temporary directory');
  }
  return {
    target: options['--target'],
    logPath: options['--log'],
    gateFile: options['--gate-file'] ? path.resolve(options['--gate-file']) : null,
  };
}

let options;
try {
  options = parseOptions(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`workspace-mcp fixture: ${error.message}\n`, 'utf8');
  process.exit(1);
}

const { target, logPath, gateFile } = options;
const pending = new Map();
let sequence = 0;
let writeCount = 0;
let stopping = false;
let exitLogged = false;
let input;

function log(event, fields = {}) {
  const entry = {
    ...fields,
    seq: ++sequence,
    time: new Date().toISOString(),
    pid: process.pid,
    target,
    id: fields.id ?? null,
    method: fields.method ?? null,
    event,
  };
  try {
    fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8' });
  } catch (error) {
    process.stderr.write(`workspace-mcp fixture: cannot append log: ${error.message}\n`, 'utf8');
    process.exit(1);
  }
}

function respond(id, method, result, error) {
  if (stopping) {
    log('response', { id, method, suppressed: true, reason: 'shutdown' });
    return;
  }
  const message = error
    ? { jsonrpc: '2.0', id, error }
    : { jsonrpc: '2.0', id, result };
  log('response', { id, method, suppressed: false, message });
  process.stdout.write(`${JSON.stringify(message)}\n`, 'utf8');
}

function rpcError(id, method, code, message) {
  respond(id, method, undefined, { code, message });
}

function clearTask(task) {
  if (task.immediate) clearImmediate(task.immediate);
  if (task.timer) clearTimeout(task.timer);
  if (task.poller) clearInterval(task.poller);
  pending.delete(task.id);
}

function cancelTask(task, reason) {
  task.cancelled = true;
  clearTask(task);
  log('dispatch', {
    id: task.id,
    method: task.method,
    name: task.name,
    operation: task.args.operation,
    status: task.dispatched ? 'cancelled-after-dispatch' : 'suppressed',
    dispatched: task.dispatched,
    reason,
    writeCount,
  });
  log('response', { id: task.id, method: task.method, suppressed: true, reason });
}

function recordExit(reason, code) {
  if (exitLogged) return;
  exitLogged = true;
  log('exit', { reason, code, writeCount, pendingCount: pending.size });
}

function shutdown(reason, code = 0) {
  if (stopping) return;
  stopping = true;
  for (const task of [...pending.values()]) cancelTask(task, reason);
  if (input) input.close();
  process.stdin.pause();
  recordExit(reason, code);
  // Flush protocol output when possible, but never wait indefinitely on a blocked pipe.
  const deadline = setTimeout(() => process.exit(code), 250);
  process.stdout.end(() => {
    clearTimeout(deadline);
    process.exit(code);
  });
}

function cursorFor(kind) {
  return Buffer.from(JSON.stringify({ fixture: 'workspace-mcp', target, kind, page: 2 }), 'utf8')
    .toString('base64url');
}

function pageFor(params, kind) {
  if (params.cursor === undefined) return 1;
  if (typeof params.cursor !== 'string' || params.cursor !== cursorFor(kind)) {
    throw new Error(`Invalid or foreign ${kind} cursor for target ${target}`);
  }
  return 2;
}

function inputSchema() {
  return {
    type: 'object',
    description: `Target ${target} workspace fixture arguments (not interchangeable with the other target).`,
    properties: {
      tag: { type: 'string', description: `Optional echo tag for target ${target}.` },
      target: { type: 'string', const: target, description: `If supplied, must identify target ${target}.` },
      operation: {
        type: 'string',
        enum: ['read', 'write', 'hold', 'fail'],
        default: 'read',
        description: 'Read identity, count a write, wait for gate/deadline, or return a tool error.',
      },
      delayMs: {
        type: 'integer', minimum: 0, maximum: 5000,
        description: 'Hold deadline in milliseconds; defaults to 5000 with a gate, otherwise 1000.',
      },
    },
    additionalProperties: false,
  };
}

function tool(name) {
  return {
    name,
    description: `${name} served exclusively by workspace fixture target ${target}.`,
    inputSchema: inputSchema(),
  };
}

function listResult(method, params) {
  const page = pageFor(params, method);
  if (method === 'tools/list') {
    return page === 1
      ? { tools: [tool('workspace_echo')], nextCursor: cursorFor(method) }
      : { tools: [tool(`target_only_${target}`)] };
  }
  if (method === 'resources/list') {
    return page === 1
      ? {
          resources: [{ uri: 'fixture://identity', name: 'identity', description: `Shared URI, target ${target} identity.`, mimeType: 'application/json' }],
          nextCursor: cursorFor(method),
        }
      : {
          resources: [{ uri: `fixture://${target}/info`, name: `target_info_${target}`, description: `Only target ${target} can read this URI.`, mimeType: 'application/json' }],
        };
  }
  return page === 1
    ? {
        resourceTemplates: [{ uriTemplate: 'fixture://identity/{name}', name: 'identity_template', description: `Shared template served by target ${target}.`, mimeType: 'application/json' }],
        nextCursor: cursorFor(method),
      }
    : {
        resourceTemplates: [{ uriTemplate: `fixture://${target}/items/{name}`, name: `target_template_${target}`, description: `Template owned by target ${target}.`, mimeType: 'application/json' }],
      };
}

function readResource(uri) {
  if (typeof uri !== 'string') throw new Error('resources/read requires a string uri');
  let name = null;
  if (uri !== 'fixture://identity' && uri !== `fixture://${target}/info`) {
    const sharedPrefix = 'fixture://identity/';
    const ownPrefix = `fixture://${target}/items/`;
    const prefix = uri.startsWith(sharedPrefix) ? sharedPrefix : uri.startsWith(ownPrefix) ? ownPrefix : null;
    const suffix = prefix ? uri.slice(prefix.length) : '';
    if (!suffix || suffix.includes('/') || suffix.includes('?') || suffix.includes('#')) {
      throw new Error(`Unknown or foreign resource URI for target ${target}: ${uri}`);
    }
    name = suffix;
  }
  const identity = { target, uri, name, writeCount };
  return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(identity) }] };
}

function validateArguments(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Tool arguments must be an object');
  }
  for (const key of Object.keys(raw)) {
    if (!['tag', 'target', 'operation', 'delayMs'].includes(key)) throw new Error(`Unknown argument: ${key}`);
  }
  if (raw.tag !== undefined && typeof raw.tag !== 'string') throw new Error('tag must be a string');
  if (raw.target !== undefined && raw.target !== target) throw new Error(`target must equal ${target}`);
  const operation = raw.operation === undefined ? 'read' : raw.operation;
  if (!['read', 'write', 'hold', 'fail'].includes(operation)) throw new Error('Invalid operation');
  if (raw.delayMs !== undefined && (!Number.isInteger(raw.delayMs) || raw.delayMs < 0 || raw.delayMs > 5000)) {
    throw new Error('delayMs must be an integer from 0 through 5000');
  }
  return { ...raw, operation };
}

function completeCall(task, extra = {}) {
  if (task.cancelled || stopping || !pending.has(task.id)) return;
  clearTask(task);
  const isError = task.args.operation === 'fail';
  const identity = {
    target,
    name: task.name,
    tag: task.args.tag ?? null,
    operation: task.args.operation,
    writeCount,
    ...extra,
  };
  if (isError) identity.error = `Requested fixture failure on target ${target}`;
  const result = {
    content: [{ type: 'text', text: `[target=${target}] ${JSON.stringify(identity)}` }],
    structuredContent: identity,
    ...(isError ? { isError: true } : {}),
  };
  respond(task.id, task.method, result);
}

function dispatchCall(task) {
  task.immediate = null;
  if (task.cancelled || stopping || !pending.has(task.id)) return;
  // The dispatch record is durable before incrementing the business write counter.
  log('dispatch', {
    id: task.id,
    method: task.method,
    name: task.name,
    operation: task.args.operation,
    status: 'dispatched',
    dispatched: true,
    writeCount,
  });
  task.dispatched = true;
  if (task.args.operation === 'write') writeCount += 1;
  if (task.args.operation !== 'hold') {
    completeCall(task);
    return;
  }
  const delayMs = task.args.delayMs ?? (gateFile ? 5000 : 1000);
  const finish = (releasedBy) => completeCall(task, { delayMs, releasedBy });
  if (gateFile && fs.existsSync(gateFile)) {
    finish('gate');
    return;
  }
  if (delayMs === 0) {
    finish('timeout');
    return;
  }
  if (gateFile) {
    task.poller = setInterval(() => {
      if (fs.existsSync(gateFile)) finish('gate');
    }, 20);
  }
  task.timer = setTimeout(() => finish('timeout'), delayMs);
}

function handleCall(id, method, params) {
  if (!['workspace_echo', `target_only_${target}`].includes(params.name)) {
    throw new Error(`Unknown or foreign tool for target ${target}: ${String(params.name)}`);
  }
  const args = validateArguments(params.arguments === undefined ? {} : params.arguments);
  if (pending.has(id)) throw new Error('Request id is already pending');
  const task = { id, method, name: params.name, args, cancelled: false, dispatched: false, immediate: null, timer: null, poller: null };
  pending.set(id, task);
  task.immediate = setImmediate(() => dispatchCall(task));
}

function handleMessage(message) {
  if (stopping) return;
  const isObject = message !== null && typeof message === 'object' && !Array.isArray(message);
  const hasId = isObject && Object.hasOwn(message, 'id');
  const validId = hasId && (typeof message.id === 'string' || (typeof message.id === 'number' && Number.isFinite(message.id)));
  const method = isObject && typeof message.method === 'string' ? message.method : null;
  if (!isObject || message.jsonrpc !== '2.0' || !method || (hasId && !validId)) {
    log('invalid', { id: validId ? message.id : null, method, message });
    rpcError(validId ? message.id : null, method, -32600, 'Invalid JSON-RPC request');
    return;
  }
  const id = hasId ? message.id : null;
  const params = message.params === undefined ? {} : message.params;
  const event = method === 'initialize' ? 'initialize'
    : method.endsWith('/list') ? 'list'
    : method === 'resources/read' ? 'read'
    : method === 'tools/call' ? 'call'
    : method === 'notifications/cancelled' ? 'cancel'
    : method === 'notifications/initialized' ? 'initialized'
    : method === 'ping' ? 'ping'
    : hasId ? 'request' : 'notification';
  log(event, {
    id: method === 'notifications/cancelled' ? params?.requestId ?? id : id,
    method,
    params,
    ...(method === 'notifications/cancelled' ? { notificationId: id } : {}),
  });
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    if (hasId) rpcError(id, method, -32602, 'params must be an object');
    return;
  }
  if (method === 'notifications/cancelled') {
    const task = pending.get(params.requestId);
    if (task) cancelTask(task, params.reason ?? 'cancelled');
    if (hasId) rpcError(id, method, -32600, 'Cancellation must be a notification');
    return;
  }
  if (method === 'notifications/initialized') {
    if (hasId) rpcError(id, method, -32600, 'Initialized must be a notification');
    return;
  }
  // Unknown notifications are deliberately ignored, per JSON-RPC.
  if (!hasId) return;
  if (pending.has(id)) {
    rpcError(id, method, -32600, 'Request id is already pending');
    return;
  }
  try {
    switch (method) {
      case 'initialize':
        if (typeof params.protocolVersion !== 'string' || !params.protocolVersion) {
          throw new Error('initialize requires a nonempty protocolVersion string');
        }
        respond(id, method, {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
          serverInfo: { name: `workspace-mcp-fixture-${target}`, version: '1.0.0' },
          instructions: `Workspace MCP fixture target ${target}. Tools and resources belong to target ${target}; do not reuse foreign cursors.`,
        });
        break;
      case 'ping':
        respond(id, method, {});
        break;
      case 'tools/list':
      case 'resources/list':
      case 'resources/templates/list':
        respond(id, method, listResult(method, params));
        break;
      case 'resources/read':
        respond(id, method, readResource(params.uri));
        break;
      case 'tools/call':
        handleCall(id, method, params);
        break;
      default:
        rpcError(id, method, -32601, `Method not found: ${method}`);
    }
  } catch (error) {
    rpcError(id, method, -32602, error.message);
  }
}

log('start', { argv: process.argv.slice(2), cwd: process.cwd(), logPath, gateFile, writeCount });
process.stdin.setEncoding('utf8');
process.stdout.setDefaultEncoding('utf8');
process.stderr.setDefaultEncoding('utf8');
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.stdin.on('error', (error) => {
  process.stderr.write(`workspace-mcp fixture: stdin error: ${error.message}\n`, 'utf8');
  shutdown('stdin-error', 1);
});
process.stdout.on('error', (error) => {
  process.stderr.write(`workspace-mcp fixture: stdout error: ${error.message}\n`, 'utf8');
  shutdown('stdout-error', 1);
});
process.on('uncaughtException', (error) => {
  process.stderr.write(`workspace-mcp fixture: uncaught exception: ${error.stack ?? error.message}\n`, 'utf8');
  shutdown('uncaught-exception', 1);
});
process.on('unhandledRejection', (error) => {
  process.stderr.write(`workspace-mcp fixture: unhandled rejection: ${String(error)}\n`, 'utf8');
  shutdown('unhandled-rejection', 1);
});
process.on('exit', (code) => recordExit('process-exit', code));
input = readline.createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity });
input.on('line', (line) => {
  if (stopping || !line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch (error) {
    log('parse-error', { line, error: error.message });
    rpcError(null, null, -32700, 'Parse error');
    return;
  }
  handleMessage(message);
});
input.on('close', () => shutdown('stdin-eof'));
