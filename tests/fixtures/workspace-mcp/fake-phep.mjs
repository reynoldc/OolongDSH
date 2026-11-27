import path from 'node:path';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

// Deliberately public-gateway-shaped fake; it must not implement a naked bridge_ping tool.
const options = {};
for (let index = 2; index < process.argv.length; index += 2) {
  const flag = process.argv[index], value = process.argv[index + 1];
  if (!['--project-file', '--mode', '--log'].includes(flag) || value === undefined || Object.hasOwn(options, flag)) throw new Error('Invalid fake PHEP arguments');
  options[flag] = value;
}
const mode = options['--mode'] ?? 'good';
if (!options['--project-file'] || !path.isAbsolute(options['--project-file']) || !['good', 'wrong', 'missing', 'offline', 'unguarded'].includes(mode) || (options['--log'] && !path.isAbsolute(options['--log']))) throw new Error('Fake PHEP requires an absolute project file and log with a supported mode');
const projectFile = path.resolve(options['--project-file']);
const sha1 = value => createHash('sha1').update(path.resolve(value).replaceAll('\\', '/').toLowerCase(), 'utf8').digest('hex');
const schemaHash = 'd746974fa9afd5e9';
const inputSchema = { type: 'object', properties: {}, required: [], additionalProperties: false };
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
let sequence = 0, requests = 0, pingCount = 0;
function log(event, data = {}) {
  if (options['--log']) appendFileSync(options['--log'], JSON.stringify({ seq: ++sequence, event, pid: process.pid, ...data }) + '\n', 'utf8');
}
function toolResult(result, ok = true) {
  const structuredContent = ok ? { ok: true, result } : { ok: false, error: { code: 'EDITOR_NOT_STARTED', message: 'Fixture bridge is offline.' } };
  return { isError: !ok, structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] };
}
function publicCall(name, args) {
  if (name === 'list_tools') return toolResult({ domain: args.domain ?? null, query: args.query ?? null, total: 1, count: 1, next_cursor: null,
    items: [{ name: 'bridge_ping', title: 'Bridge Ping', domain: 'editor', gateway: 'editor_tools', description: 'Fixture identity probe', annotations, schema_hash: schemaHash }] });
  if (name === 'describe_tool') {
    if (args.tool_name !== 'bridge_ping') throw { code: -32602, message: 'Unknown real tool' };
    return toolResult({ name: 'bridge_ping', title: 'Bridge Ping', description: 'Fixture identity probe', toolset: 'editor', gateway: 'editor_tools', input_schema: inputSchema, output_schema: null, annotations, schema_hash: schemaHash });
  }
  if (name === 'editor_tools') {
    if (args.op !== 'bridge_ping' || !args.params || typeof args.params !== 'object' || Array.isArray(args.params) || Object.keys(args.params).length) throw { code: -32602, message: 'Only gateway bridge_ping with empty params is supported' };
    pingCount++;
    if (mode === 'offline') return toolResult(null, false);
    const target = mode === 'wrong' ? path.join(path.dirname(projectFile), 'WrongProject.uproject') : projectFile;
    const identity = { server: 'PHEditorPortal', protocol_version: 'v1', bridge_identity_version: 1, project_file: target,
      project_id: sha1(target), editor_pid: process.pid, instance_id: '0123456789abcdef0123456789abcdef' };
    if (mode === 'missing') delete identity.project_file;
    if (mode === 'unguarded') { identity.bridge_identity_version = 0; delete identity.instance_id; }
    return toolResult(identity);
  }
  if (name === 'playbooks') return toolResult({ items: [], count: 0, total: 0, next_cursor: null });
  throw { code: -32601, message: 'Unknown public tool; use list_tools and domain gateway' };
}
function handle(method, params = {}) {
  if (method === 'initialize') return { protocolVersion: params.protocolVersion ?? '2025-06-18', capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: 'fake-phep', version: '1.0.0' }, instructions: 'Offline synthetic PHEP identity fixture.' };
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: [
    { name: 'list_tools', description: 'Discover real tools', inputSchema: { type: 'object', properties: { domain: { type: 'string' }, query: { type: 'string' }, limit: { type: 'integer' } }, additionalProperties: false } },
    { name: 'describe_tool', description: 'Read real schema', inputSchema: { type: 'object', properties: { tool_name: { type: 'string' } }, required: ['tool_name'], additionalProperties: false } },
    { name: 'editor_tools', description: 'Editor gateway', inputSchema: { type: 'object', properties: { op: { type: 'string', enum: ['bridge_ping'] }, params: inputSchema }, required: ['op', 'params'], additionalProperties: false } },
    { name: 'playbooks', description: 'Fixture meta tool', inputSchema: { type: 'object' } },
  ] };
  if (method === 'tools/call') return publicCall(params.name, params.arguments ?? {});
  if (method === 'resources/list') return { resources: [{ uri: 'unreal://tool-surface', name: 'Fixture public catalog', mimeType: 'application/json' }] };
  if (method === 'resources/templates/list') return { resourceTemplates: [] };
  if (method === 'resources/read') {
    if (params.uri !== 'unreal://tool-surface') throw { code: -32602, message: 'Unknown fixture resource' };
    return { contents: [{ uri: params.uri, mimeType: 'application/json', text: JSON.stringify({ fixture: true, project_id: sha1(projectFile) }) }] };
  }
  if (method === 'prompts/list') return { prompts: [] };
  throw { code: -32601, message: 'Method not found' };
}
log('start', { mode });
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n'); return; }
  requests++;
  log('request', { id: message.id ?? null, method: message.method, params: message.params ?? {} });
  if (message.id === undefined) return;
  let response;
  try { response = { jsonrpc: '2.0', id: message.id, result: handle(message.method, message.params) }; }
  catch (error) { response = { jsonrpc: '2.0', id: message.id, error: { code: error.code ?? -32603, message: error.message ?? 'Fixture error' } }; }
  log('response', { id: message.id, message: response });
  process.stdout.write(JSON.stringify(response) + '\n');
});
lines.on('close', () => { log('exit', { requests, pingCount }); });
