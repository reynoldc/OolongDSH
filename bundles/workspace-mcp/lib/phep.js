import { realpath, stat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const TIMEOUT = 15000;
// First bridge discovery scans up to 10 ports (5s each), then executes HTTP (30s).
// Identity-only allowance; catalog/business defaults stay unchanged and cancellation is preserved.
const BRIDGE_IDENTITY_TIMEOUT = 90000;
const MAX_TEXT = 64 * 1024;
const SDK_ENV = process.platform === 'win32'
  ? ['APPDATA', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'PATH', 'PROCESSOR_ARCHITECTURE', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'PROGRAMFILES']
  : ['HOME', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'USER'];
const GATEWAYS = new Set(['animation', 'asset', 'blueprint', 'cinematics', 'component', 'data', 'debug', 'diagnostics', 'editor', 'gameplay', 'level', 'material', 'monster', 'niagara', 'object', 'scene', 'scripting', 'snapshot', 'terrain', 'umg', 'viewport'].map(name => `${name}_tools`));
const METHODS = new Set(['tools/call', 'tools/list', 'resources/list', 'resources/templates/list', 'resources/read', 'prompts/list', 'prompts/get']);
const TARGET_ENV = /^(?:PH_EDITOR(?:_|$)|PHEP(?:_|$)|UE(?:5)?_(?:ROOT|EDITOR|ENGINE)|UNREAL_(?:EDITOR|ENGINE)|PYTHON|PIP|DOTNET|COMPLUS)/i;
const PROJECT_FIELDS = new Set(['project', 'projectfile', 'projectpath', 'uproject', 'uprojectfile', 'targetproject', 'targetprojectfile']);
const ROOT_FIELDS = new Set(['workspace', 'workspacepath', 'workspaceroot', 'projectroot', 'projectdir', 'projectdirectory', 'root']);
const UNBOUND_FIELDS = new Set(['port', 'portfile', 'stateroot', 'engineroot', 'enginedir', 'editorexe', 'gateway', 'gatewaypath', 'command', 'env']);
const absolute = value => typeof value === 'string' && path.isAbsolute(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keyOf = value => path.normalize(value).replaceAll('\\', '/').replace(/\/$/, '').toLowerCase();
const samePath = (a, b) => process.platform === 'win32' ? keyOf(a) === keyOf(b) : path.normalize(a) === path.normalize(b);
const projectId = value => createHash('sha1').update(path.resolve(value).replaceAll('\\', '/').toLowerCase(), 'utf8').digest('hex');
const inside = (root, value) => {
  const relative = path.relative(root, value);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
};
function fail(suffix, message) {
  const error = new Error(message);
  error.code = `WORKSPACE_MCP_IDENTITY_${suffix}`;
  return error;
}
function aborted(signal) {
  if (signal?.aborted) throw fail('CANCELLED', 'PHEP identity verification was cancelled.');
}
async function canonical(value, kind, base) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw fail('CONFIG', 'PHEP binding contains an invalid path.');
  try {
    const result = await realpath(base ? path.resolve(base, value) : value);
    const info = await stat(result);
    if (kind === 'file' ? !info.isFile() : !info.isDirectory()) throw new Error('Wrong entity type');
    return result;
  } catch {
    throw fail('PATH', 'PHEP binding path is unavailable or has the wrong entity type.');
  }
}
function decode(response) {
  if (!record(response) || (response.isError !== undefined && typeof response.isError !== 'boolean')) throw fail('PROTOCOL', 'Invalid MCP tool result.');
  if (response.isError === true) throw fail('UNAVAILABLE', 'PHEP identity control request failed.');
  let envelope;
  // A present but malformed structuredContent never falls back to permissive text.
  if (Object.hasOwn(response, 'structuredContent')) envelope = response.structuredContent;
  else {
    if (!Array.isArray(response.content) || response.content.length !== 1 || !record(response.content[0]) || response.content[0].type !== 'text' || typeof response.content[0].text !== 'string' || Buffer.byteLength(response.content[0].text, 'utf8') > MAX_TEXT) {
      throw fail('PROTOCOL', 'PHEP identity text result is missing, ambiguous or oversized.');
    }
    try { envelope = JSON.parse(response.content[0].text); }
    catch { throw fail('PROTOCOL', 'PHEP identity text result is not valid JSON.'); }
  }
  if (!record(envelope) || typeof envelope.ok !== 'boolean') throw fail('PROTOCOL', 'PHEP identity result lacks a valid envelope.');
  if (envelope.ok !== true) throw fail('UNAVAILABLE', 'PHEP identity control request was rejected.');
  if (!record(envelope.result)) throw fail('PROTOCOL', 'PHEP identity result lacks an object result.');
  return envelope.result;
}
async function control(connection, name, args, signal, timeout = TIMEOUT) {
  aborted(signal);
  if (!connection || typeof connection.rawRequest !== 'function') throw fail('CONNECTION', 'PHEP identity requires a pinned raw MCP connection.');
  let response;
  try { response = await connection.rawRequest('tools/call', { name, arguments: args }, { signal, timeout }); }
  catch { aborted(signal); throw fail('UNAVAILABLE', 'PHEP identity control transport failed.'); }
  aborted(signal);
  return decode(response);
}
function schemaValid(schema) {
  return record(schema) && schema.type === 'object' && record(schema.properties) && Object.keys(schema.properties).length === 0 && Array.isArray(schema.required) && schema.required.length === 0 && schema.additionalProperties === false;
}
function hashValid(value) { return typeof value === 'string' && /^(?:[0-9a-f]{16}|[0-9a-f]{64})$/.test(value); }
async function probe(connection, binding, signal) {
  const list = await control(connection, 'list_tools', { domain: 'editor', query: 'bridge_ping', limit: 50 }, signal);
  if (!Array.isArray(list.items) || !Number.isSafeInteger(list.count) || list.count !== list.items.length || !Number.isSafeInteger(list.total) || list.total < list.count || list.next_cursor !== null || list.total !== list.count || list.items.some(item => !record(item))) throw fail('ROUTE', 'PHEP identity discovery returned an incomplete or invalid catalog.');
  const matches = list.items.filter(item => item.name === 'bridge_ping');
  if (matches.length !== 1 || matches[0].domain !== 'editor' || matches[0].gateway !== 'editor_tools' || !hashValid(matches[0].schema_hash)) throw fail('ROUTE', 'PHEP identity probe is missing or ambiguously routed.');
  const description = await control(connection, 'describe_tool', { tool_name: 'bridge_ping' }, signal);
  if (description.name !== 'bridge_ping' || description.toolset !== 'editor' || description.gateway !== matches[0].gateway || description.schema_hash !== matches[0].schema_hash || !schemaValid(description.input_schema) || !record(description.annotations) || description.annotations.readOnlyHint !== true || description.annotations.destructiveHint !== false) throw fail('ROUTE', 'PHEP identity probe route or schema is incompatible.');
  const ping = await control(connection, description.gateway, { op: 'bridge_ping', params: {} }, signal, BRIDGE_IDENTITY_TIMEOUT);
  if (ping.server !== 'PHEditorPortal' || ping.protocol_version !== 'v1' || ping.bridge_identity_version !== 1 || !Number.isSafeInteger(ping.editor_pid) || ping.editor_pid <= 0 || typeof ping.instance_id !== 'string' || !/^[0-9a-f]{32}$/.test(ping.instance_id) || typeof ping.project_file !== 'string' || !path.isAbsolute(ping.project_file) || typeof ping.project_id !== 'string' || !/^[0-9a-f]{40}$/.test(ping.project_id)) throw fail('PROTOCOL', 'PHEP bridge lacks a valid guarded instance identity.');
  const actual = await canonical(ping.project_file, 'file');
  if (!samePath(actual, binding.projectFile) || !samePath(path.resolve(ping.project_file), binding.projectFile) || projectId(ping.project_file) !== binding.phepProjectId || ping.project_id !== binding.phepProjectId) throw fail('PROJECT_MISMATCH', 'PHEP bridge belongs to a different project or path identity.');
  return Object.freeze({ validator: 'phep', server: ping.server, protocolVersion: 'v1', bridgeIdentityVersion: 1,
    projectFile: binding.projectFile, projectId: binding.phepProjectId, editorPid: ping.editor_pid,
    instanceId: ping.instance_id, gateway: description.gateway, schemaHash: description.schema_hash });
}
function controlledEnv(binding, workspace, projectFile, pluginRoot) {
  const env = {};
  for (const name of SDK_ENV) {
    const value = Object.entries(process.env).find(([key]) => key.toUpperCase() === name.toUpperCase())?.[1];
    if (typeof value === 'string' && !value.startsWith('()')) env[name] = value;
  }
  const forced = {
    PH_EDITOR_PORTAL_PROJECT_FILE: projectFile,
    PH_EDITOR_PORTAL_PLUGIN_ROOT: pluginRoot,
    PH_EDITOR_PORTAL_MODE: 'gateway',
    PH_EDITOR_PORTAL_MCP_LAUNCH: '1',
    PHEP_PLUGIN_ROOT: pluginRoot,
    PHEP_GATEWAY: path.join(pluginRoot, 'Intermediate', 'MCPGateway', 'Runtime', 'phep_mcp_gateway.exe'),
  };
  if (binding.env !== undefined && !record(binding.env)) throw fail('CONFIG', 'PHEP binding env must be an object.');
  const seen = new Set();
  for (const [name, value] of Object.entries(binding.env ?? {})) {
    const upper = name.toUpperCase();
    if (seen.has(upper) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || typeof value !== 'string' || value.includes('\0')) throw fail('ENV_CONFLICT', 'PHEP binding has ambiguous or invalid environment entries.');
    seen.add(upper);
    if (Object.hasOwn(forced, upper)) {
      const equal = upper.endsWith('ROOT') || upper.endsWith('FILE') || upper === 'PHEP_GATEWAY'
        ? path.isAbsolute(value) && samePath(path.resolve(value), forced[upper]) : value === forced[upper];
      if (!equal) throw fail('ENV_CONFLICT', 'PHEP binding contains a conflicting target environment override.');
    } else if (upper === 'PH_EDITOR_PROJECT_FILE') {
      if (!path.isAbsolute(value) || !samePath(path.resolve(value), projectFile)) throw fail('ENV_CONFLICT', 'PHEP binding contains a conflicting legacy project override.');
      // The legacy alias is deliberately removed; the formal project variable is authoritative.
    } else if (TARGET_ENV.test(upper)) throw fail('ENV_CONFLICT', 'PHEP binding contains an unsupported target or runtime environment override.');
    else {
      for (const old of Object.keys(env)) if (old.toUpperCase() === upper) delete env[old];
      env[name] = value;
    }
  }
  return Object.freeze({ ...env, ...forced });
}
async function targetPath(value, binding, exact, kind = 'file') {
  if (typeof value !== 'string' || !value || (!path.isAbsolute(value) && path.win32.isAbsolute(value))) throw fail('TARGET', 'PHEP request contains an invalid or foreign target path.');
  const resolved = path.resolve(binding.workspacePath, value);
  if (!inside(binding.workspacePath, resolved)) throw fail('TARGET', 'PHEP request targets a different workspace.');
  let actual;
  // Output paths can be absent, so verify the nearest existing ancestor as well as lexical containment.
  let ancestor = resolved;
  const suffix = [];
  for (;;) {
    try { actual = await realpath(ancestor); break; }
    catch (error) {
      if (error.code !== 'ENOENT' || ancestor === path.dirname(ancestor)) throw fail('TARGET', 'PHEP request target cannot be verified.');
      suffix.unshift(path.basename(ancestor)); ancestor = path.dirname(ancestor);
    }
  }
  actual = path.join(actual, ...suffix);
  if (!inside(binding.workspacePath, actual) || (exact && (!samePath(resolved, exact) || !samePath(actual, exact)))) throw fail('TARGET', 'PHEP request targets a different project or workspace entity.');
  if (exact && kind === 'file') await canonical(actual, 'file');
}
async function checkTargets(value, binding, identity, state = { nodes: 0, seen: new Set() }, depth = 0) {
  if (++state.nodes > 10000 || depth > 32) throw fail('TARGET', 'PHEP request target structure exceeds verification bounds.');
  if (value === null || typeof value !== 'object') return;
  if (state.seen.has(value)) throw fail('TARGET', 'PHEP request parameters are cyclic.');
  state.seen.add(value);
  if (Array.isArray(value)) {
    for (const entry of value) await checkTargets(entry, binding, identity, state, depth + 1);
  } else {
    for (const [rawKey, entry] of Object.entries(value)) {
      const key = rawKey.replace(/[_-]/g, '').toLowerCase();
      if (PROJECT_FIELDS.has(key) || /(?:project|uproject).*(?:file|path)$/.test(key)) await targetPath(entry, binding, binding.projectFile);
      else if (ROOT_FIELDS.has(key)) await targetPath(entry, binding, binding.workspacePath, 'directory');
      else if (key === 'pluginroot') await targetPath(entry, binding, path.join(binding.workspacePath, 'Plugins', 'PHEditorPortal'), 'directory');
      else if (key === 'projectid' && entry !== identity.projectId) throw fail('TARGET', 'PHEP request has a conflicting project identity.');
      else if (key === 'instanceid' && entry !== identity.instanceId) throw fail('TARGET', 'PHEP request has a conflicting instance identity.');
      else if (key === 'editorpid' && entry !== identity.editorPid) throw fail('TARGET', 'PHEP request has a conflicting process identity.');
      else if (UNBOUND_FIELDS.has(key)) throw fail('TARGET', 'PHEP request contains an unapproved target override.');
      else if (key === 'uri' && typeof entry === 'string' && /^file:/i.test(entry)) {
        let filename;
        try { filename = fileURLToPath(entry); } catch { throw fail('TARGET', 'PHEP request has an invalid file target URI.'); }
        await targetPath(filename, binding);
      } else if (typeof entry === 'string' && /(?:path|file|dir|directory|cwd)$/.test(key) && (path.isAbsolute(entry) || path.win32.isAbsolute(entry))) {
        const virtualAsset = /^\/(?:Game|Engine)(?:\/|$)/.test(entry) && (key === 'path' || /(?:asset|object|package|mesh|material|animation|level|sequence|skeleton).*path$/.test(key));
        if (!virtualAsset) await targetPath(entry, binding);
      }
      // Script bodies and opaque tool data are NOT sandboxed or parsed as executable code.
      await checkTargets(entry, binding, identity, state, depth + 1);
    }
  }
  state.seen.delete(value);
}
function checkRequest(method, params) {
  if (!METHODS.has(method) || !record(params)) throw fail('REQUEST', 'Unsupported PHEP business request shape.');
  if (method !== 'tools/call') return;
  if (typeof params.name !== 'string' || !record(params.arguments)) throw fail('REQUEST', 'PHEP tool call requires a public name and object arguments.');
  if (GATEWAYS.has(params.name)) {
    if (typeof params.arguments.op !== 'string' || !/^[a-z][a-z0-9_]*$/.test(params.arguments.op) || !record(params.arguments.params)) throw fail('REQUEST', 'PHEP gateway requires an operation and object params.');
  } else if (!['list_tools', 'describe_tool', 'playbooks'].includes(params.name)) throw fail('ROUTE', 'PHEP business calls must use public meta tools or domain gateways.');
}

/** Pure Node validator. Local path/instance evidence is routing validation, not server authentication or a script sandbox. */
export function createPhepValidator() {
  const prepared = new WeakSet();
  const initialized = new WeakMap();
  return Object.freeze({
    id: 'phep',
    async prepare(binding) {
      if (!record(binding) || binding.validator !== 'phep' || binding.identityMode !== 'strict' || typeof binding.serverName !== 'string' || !binding.serverName || !Array.isArray(binding.args) || binding.args.length !== 0 || !absolute(binding.workspacePath) || !absolute(binding.cwd) || !absolute(binding.command)) throw fail('CONFIG', 'PHEP strict binding requires absolute workspace, cwd and BAT with empty args.');
      const workspace = await canonical(binding.workspacePath, 'directory');
      const cwd = await canonical(binding.cwd, 'directory');
      if (!samePath(cwd, workspace)) throw fail('CONFIG', 'PHEP binding cwd must equal its workspace.');
      let projectFile;
      if (binding.projectFile !== undefined) {
        projectFile = await canonical(binding.projectFile, 'file', workspace);
        if (!inside(workspace, path.resolve(workspace, binding.projectFile))) throw fail('PROJECT_MISMATCH', 'PHEP explicit project spelling must be inside its workspace.');
      }
      else {
        let entries;
        try { entries = await readdir(workspace, { withFileTypes: true }); } catch { throw fail('PATH', 'PHEP workspace project discovery failed.'); }
        const candidates = entries.filter(entry => /\.uproject$/i.test(entry.name));
        if (candidates.length !== 1) throw fail('PROJECT_AMBIGUOUS', 'PHEP workspace requires exactly one root project or an approved explicit project file.');
        projectFile = await canonical(path.join(workspace, candidates[0].name), 'file');
      }
      if (!inside(workspace, projectFile) || !/\.uproject$/i.test(projectFile)) throw fail('PROJECT_MISMATCH', 'PHEP binding project must be an existing in-workspace uproject.');
      const expectedBat = path.join(workspace, 'Plugins', 'PHEditorPortal', 'Tools', 'StartPHEditorPortalMCP.bat');
      const bat = await canonical(expectedBat, 'file');
      const command = await canonical(binding.command, 'file');
      const pluginRoot = await canonical(path.join(workspace, 'Plugins', 'PHEditorPortal'), 'directory');
      if (!samePath(bat, expectedBat) || !samePath(command, bat) || !samePath(pluginRoot, path.join(workspace, 'Plugins', 'PHEditorPortal'))) throw fail('BAT_MISMATCH', 'PHEP binding must use the canonical workspace plugin BAT.');
      const result = Object.freeze({ ...binding, workspacePath: workspace, command, args: Object.freeze([]), cwd: workspace,
        env: controlledEnv(binding, workspace, projectFile, pluginRoot), projectFile, phepProjectId: projectId(projectFile) });
      prepared.add(result);
      return result;
    },
    async initialize(connection, binding, signal) {
      if (!prepared.has(binding)) throw fail('CONFIG', 'PHEP binding was not prepared by this validator.');
      initialized.delete(connection);
      const identity = await probe(connection, binding, signal);
      initialized.set(connection, { binding, identity });
      return identity;
    },
    async beforeRequest(connection, binding, method, params, identity, signal) {
      aborted(signal);
      const prior = initialized.get(connection);
      if (!prior || prior.binding !== binding || prior.identity !== identity) throw fail('CONNECTION', 'PHEP request has no matching initialized connection identity.');
      checkRequest(method, params);
      await checkTargets(params, binding, identity);
      let current;
      try { current = await probe(connection, binding, signal); }
      catch (error) { initialized.delete(connection); throw error; }
      if (current.instanceId !== identity.instanceId || current.editorPid !== identity.editorPid || current.gateway !== identity.gateway || current.schemaHash !== identity.schemaHash || current.projectId !== identity.projectId) {
        initialized.delete(connection);
        throw fail('INSTANCE_CHANGED', 'PHEP connection instance or probe route changed; business request rejected.');
      }
      return identity;
    },
  });
}
