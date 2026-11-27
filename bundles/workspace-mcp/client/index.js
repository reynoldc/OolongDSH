const React = require('react');
const { z } = require('zod');
const h = React.createElement;
const NS = 'settings.workspaceMcp';
const PACKAGE = '@local/dsh-workspace-mcp/settings';
const CSS = typeof __WORKSPACE_MCP_CSS__ === 'string' ? __WORKSPACE_MCP_CSS__ : '';
const CSS_TOKEN = '@local/dsh-workspace-mcp/settings.css';
const zh = {
  title: '工作区 MCP', description: '把本机 MCP 配置绑定到已登记工作区；读取、保存和刷新不会主动连接服务器。',
  installation: '仅首次安装或更新此插件后，需要完全退出 Desktop（包括托盘）并重开；保存配置不需要重启。',
  safety: '连接成功不等于安全授权。严格模式校验远端工程身份；未验证模式无法保证远端属于该工作区。',
  workspace: '已登记工作区', chooseWorkspace: '选择工作区…', workspaceHint: '只能选择 Host 已登记的工作区，不接受任意工作区路径授权。',
  configuration: '配置选择', newConfiguration: '新建配置', empty: '尚无配置；不会自动连接任何 MCP。',
  serverName: '服务器名称', command: '可执行文件绝对路径', pathHint: '请从本机文件管理器复制完整路径；本页不上传文件，也不启动路径浏览服务。',
  cwd: '启动目录绝对路径', args: '启动参数（JSON 字符串数组）', argsHint: '例如 ["--stdio"]；这里只编辑参数，不接受整份配置 JSON。最多 64 项。',
  projectFile: '工程文件绝对路径（可选）', identityMode: '远端身份模式', strict: '严格验证', unverified: '未验证（无法确认远端工程身份）',
  validator: '身份校验器', phep: 'PHEditorPortal / PHEP', noValidator: '不使用校验器', enabled: '启用此配置',
  environment: '已配置环境变量；值不会读取或显示，保存时由 Host 保留。本页不采集密码、Token 或其他秘密。',
  save: '保存配置', remove: '移除此配置', refresh: '刷新状态', reload: '放弃草稿并载入最新配置',
  removeConfirm: '移除此工作区的 MCP 配置？不会删除服务器或工程文件。', discardConfirm: '放弃未保存的更改？',
  saved: '配置已保存；未主动连接服务器。', removed: '配置已移除。', dirty: '有未保存的更改；刷新保留草稿和原修订号。', busy: '处理中…',
  status: '运行状态', configured: '已配置', disabled: '已禁用', dormant: '休眠（尚未使用）', active: '路由器已启用', disposed: '已停止',
  unavailable: '不可用', routeErrorHistory: '路由器曾报告错误（可能来自其他会话，不代表所选配置当前不可用）。', remoteIdentity: '远端身份', verified: '已验证', initializing: '正在初始化', ready: '连接就绪', closing: '正在关闭', closed: '已关闭',
  identityUnknown: '尚无远端身份；仅配置不会触发验证。', noWorkspaces: '尚无已登记工作区。请先在 Host 打开工作区。',
  'error.remote': '请求失败。', 'error.response': 'Host 返回了无效的配置视图。', 'error.workspace': '请选择已登记工作区。',
  'error.binding': '请检查服务器名、绝对路径、身份模式和启用开关。', 'error.args': '参数必须是 JSON 字符串数组，最多 64 项。',
  'error.conflict': '其他窗口已修改配置；草稿未覆盖最新配置。请刷新，然后放弃草稿并载入最新配置后重试。',
  'error.forbidden': '仅部署所有者可读取或修改工作区 MCP 设置。'
};
const en = {
  title: 'Workspace MCP', description: 'Bind local MCP configuration to registered workspaces. Reading, saving and refreshing never initiate connections.',
  installation: 'Fully quit Desktop (including the tray) and reopen only after installing or updating this bundle. Saving configuration requires no restart.',
  safety: 'A successful connection is not a safety authorization. Strict mode validates the remote project identity; unverified mode cannot guarantee the remote belongs to this workspace.',
  workspace: 'Registered workspace', chooseWorkspace: 'Choose a workspace…', workspaceHint: 'Only Host-registered workspaces may be selected; arbitrary workspace paths do not authorize access.',
  configuration: 'Configuration', newConfiguration: 'New configuration', empty: 'No configuration. No MCP will connect automatically.',
  serverName: 'Server name', command: 'Absolute executable path', pathHint: 'Copy the full path from your local file manager. This page does not upload files or start a path browser service.',
  cwd: 'Absolute working directory', args: 'Arguments (JSON string array)', argsHint: 'For example ["--stdio"]. Only arguments, not a whole configuration JSON document. At most 64 entries.',
  projectFile: 'Absolute project file (optional)', identityMode: 'Remote identity mode', strict: 'Strict verification', unverified: 'Unverified (remote project identity is unknown)',
  validator: 'Identity validator', phep: 'PHEditorPortal / PHEP', noValidator: 'No validator', enabled: 'Enable this configuration',
  environment: 'Environment variables are configured. Values are never read or displayed and are preserved by the Host on save. This page does not collect passwords, tokens or other secrets.',
  save: 'Save configuration', remove: 'Remove configuration', refresh: 'Refresh status', reload: 'Discard draft and load latest configuration',
  removeConfirm: 'Remove the MCP configuration for this workspace? Server and project files will not be deleted.', discardConfirm: 'Discard unsaved changes?',
  saved: 'Configuration saved; no connection was initiated.', removed: 'Configuration removed.', dirty: 'Unsaved changes. Refresh preserves the draft and its original revision.', busy: 'Working…',
  status: 'Runtime status', configured: 'Configured', disabled: 'Disabled', dormant: 'Dormant (not used yet)', active: 'Router active', disposed: 'Stopped', unavailable: 'Unavailable',
  routeErrorHistory: 'The router previously reported an error. It may be from another session and does not indicate that the selected configuration is currently unavailable.',
  remoteIdentity: 'Remote identity', verified: 'Verified', initializing: 'Initializing', ready: 'Connection ready', closing: 'Closing', closed: 'Closed',
  identityUnknown: 'No remote identity yet; configuration alone does not initiate verification.', noWorkspaces: 'No registered workspaces. Open a workspace in the Host first.',
  'error.remote': 'Request failed.', 'error.response': 'The Host returned an invalid configuration view.', 'error.workspace': 'Choose a registered workspace.',
  'error.binding': 'Check the server name, absolute paths, identity mode and enabled flag.', 'error.args': 'Arguments must be a JSON string array with at most 64 entries.',
  'error.conflict': 'Another window changed the settings. Your draft has not overwritten them. Refresh, then discard the draft and load the latest configuration before retrying.',
  'error.forbidden': 'Only the deployment owner can read or change workspace MCP settings.'
};
function isAbsolutePath(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value)
    && (/^[A-Za-z]:[\\/]/.test(value) || /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(value) || /^\/(?!\/)/.test(value));
}
function draftOf(binding, workspace) {
  // Never copy env into client state or save payloads, even if an older Host included it.
  return {workspaceId: binding?.workspaceId || workspace?.id || '', serverName: binding?.serverName || '', command: binding?.command || '',
    cwd: binding?.cwd || workspace?.path || '', args: JSON.stringify(binding?.args || [], null, 2), projectFile: binding?.projectFile || '',
    identityMode: binding?.identityMode || 'strict', validator: binding?.validator || (binding?.identityMode === 'unverified' ? '' : 'phep'), enabled: binding?.enabled !== false};
}
function validateDraft(draft, workspaces) {
  if (!workspaces.some(workspace => workspace.id === draft.workspaceId)) return {error: 'error.workspace'};
  let args;
  try { args = JSON.parse(draft.args); } catch { return {error: 'error.args'}; }
  if (!Array.isArray(args) || args.length > 64 || args.some(value => typeof value !== 'string' || value.length > 4096 || /[\x00\r\n]/.test(value))) return {error: 'error.args'};
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(draft.serverName) || !isAbsolutePath(draft.command) || !isAbsolutePath(draft.cwd)
    || draft.projectFile && !isAbsolutePath(draft.projectFile) || !['strict', 'unverified'].includes(draft.identityMode)
    || !['', 'phep'].includes(draft.validator) || draft.identityMode === 'strict' && draft.validator !== 'phep'
    || draft.serverName === 'PHEditorPortal' && (draft.identityMode !== 'strict' || draft.validator !== 'phep') || typeof draft.enabled !== 'boolean') return {error: 'error.binding'};
  return {binding: {serverName: draft.serverName, command: draft.command, args, cwd: draft.cwd, enabled: draft.enabled,
    identityMode: draft.identityMode, ...(draft.validator ? {validator: draft.validator} : {}), ...(draft.projectFile ? {projectFile: draft.projectFile} : {})}};
}
function validView(view) {
  return !!view && Number.isSafeInteger(view.revision) && view.revision >= 0 && Array.isArray(view.workspaces)
    && view.workspaces.every(w => w && typeof w.id === 'string' && typeof w.title === 'string' && isAbsolutePath(w.path))
    && Array.isArray(view.bindings) && view.bindings.every(b => b && typeof b.id === 'string' && typeof b.workspaceId === 'string'
      && typeof b.serverName === 'string' && isAbsolutePath(b.command) && isAbsolutePath(b.cwd) && Array.isArray(b.args)
      && b.args.every(a => typeof a === 'string') && ['strict', 'unverified'].includes(b.identityMode))
    && !!view.status && ['dormant', 'active', 'disposed'].includes(view.status.state) && Array.isArray(view.status.owners);
}
function errorKey(error) {
  if (error?.code === 'workspace-mcp/conflict') return 'error.conflict';
  if (error?.code === 'gateway/forbidden') return 'error.forbidden';
  return 'error.remote'; // Never display raw errors that might echo commands or secrets.
}
class WorkspaceMcpController {
  constructor(remote, options = {}) {
    this.remote = remote;
    this.confirm = options.confirm || (message => typeof window.confirm === 'function' ? window.confirm(message) : false);
    this.t = options.t || (key => zh[key] || key);
    this.listeners = new Set();
    this.disposed = false;
    this.state = {view: null, selectedId: '', draft: null, expectedRevision: null, dirty: false, busy: null, error: null, notice: null};
    this.subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
    this.getSnapshot = () => this.state;
  }
  update(patch) { if (this.disposed) return; this.state = {...this.state, ...patch}; for (const listener of this.listeners) listener(); }
  dispose() { this.disposed = true; this.listeners.clear(); }
  selected(view = this.state.view) { return view?.bindings.find(binding => binding.id === this.state.selectedId); }
  accept(view, reset = false) {
    if (!validView(view)) { this.update({error: 'error.response'}); return false; }
    // Remove any accidental legacy env field before storing the response in client state.
    const safe = {...view, bindings: view.bindings.map(({env, ...binding}) => binding)};
    const preserve = this.state.dirty && !reset;
    const selectedId = safe.bindings.some(binding => binding.id === this.state.selectedId) ? this.state.selectedId : '';
    const binding = safe.bindings.find(value => value.id === selectedId);
    const workspace = safe.workspaces.find(value => value.id === (this.state.draft?.workspaceId || binding?.workspaceId)) || safe.workspaces[0];
    this.update({view: safe, ...(preserve ? {} : {selectedId, draft: draftOf(binding, workspace), expectedRevision: safe.revision, dirty: false})});
    return true;
  }
  async refresh() {
    if (this.disposed || this.state.busy) return false;
    this.update({busy: 'read', error: null, notice: null});
    try {
      const reply = await this.remote.read({});
      if (reply?.ok !== true) { this.update({error: errorKey(reply?.error)}); return false; }
      return this.accept(reply.value);
    } catch (error) { this.update({error: errorKey(error)}); return false; }
    finally { this.update({busy: null}); }
  }
  async select(id) {
    if (this.disposed || this.state.busy || !this.state.view || id && !this.state.view.bindings.some(binding => binding.id === id)) return false;
    if (this.state.dirty && !await this.confirm(this.t('discardConfirm'))) return false;
    if (this.disposed || this.state.busy) return false;
    this.update({selectedId: id, dirty: false, error: null, notice: null});
    return this.accept(this.state.view, true);
  }
  async reload() { return this.select(this.selected() ? this.state.selectedId : ''); }
  edit(field, value) {
    if (this.disposed || this.state.busy || !this.state.draft || !Object.hasOwn(this.state.draft, field)) return;
    if (this.state.selectedId && ['workspaceId', 'serverName'].includes(field)) return;
    if (field === 'workspaceId' && !this.state.view.workspaces.some(workspace => workspace.id === value)) return;
    const draft = {...this.state.draft, [field]: value};
    if (field === 'workspaceId') draft.cwd = this.state.view.workspaces.find(workspace => workspace.id === value).path;
    if (field === 'identityMode' && value === 'strict') draft.validator = 'phep';
    this.update({draft, dirty: true, error: null, notice: null});
  }
  async save() {
    if (this.disposed || this.state.busy || !this.state.view || !this.state.draft) return false;
    const checked = validateDraft(this.state.draft, this.state.view.workspaces);
    if (checked.error) { this.update({error: checked.error}); return false; }
    const workspaceId = this.state.draft.workspaceId, serverName = checked.binding.serverName;
    return this.mutate('save', {workspaceId, expectedRevision: this.state.expectedRevision, binding: checked.binding}, view => {
      this.update({selectedId: view.bindings.find(b => b.workspaceId === workspaceId && b.serverName === serverName)?.id || ''});
    }, 'saved');
  }
  async remove() {
    if (this.disposed || this.state.busy || !this.state.view) return false;
    const binding = this.selected();
    if (!binding || !await this.confirm(this.t('removeConfirm')) || this.disposed || this.state.busy) return false;
    return this.mutate('removeBinding', {workspaceId: binding.workspaceId, serverName: binding.serverName, expectedRevision: this.state.expectedRevision},
      () => this.update({selectedId: ''}), 'removed');
  }
  async mutate(method, request, onSuccess, notice) {
    this.update({busy: method, error: null, notice: null});
    try {
      const reply = await this.remote[method](request);
      if (reply?.ok !== true) { this.update({error: errorKey(reply?.error)}); return false; }
      if (!validView(reply.value)) { this.update({error: 'error.response'}); return false; }
      if (this.disposed) return false;
      onSuccess(reply.value);
      this.accept(reply.value, true);
      this.update({notice});
      return true;
    } catch (error) { this.update({error: errorKey(error)}); return false; }
    finally { this.update({busy: null}); }
  }
}
function WorkspaceMcpPage({t, controller}) {
  const state = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const uid = React.useId();
  React.useEffect(() => { if (!controller.state.view) controller.refresh(); }, [controller]);
  const view = state.view, draft = state.draft, selected = controller.selected();
  const field = (key, label, hint, props = {}) => h('div', {className: 'dsh-workspace-mcp-field', key},
    h('label', {htmlFor: `${uid}-${key}`}, t(label)), h('input', {id: `${uid}-${key}`, value: draft[key], onChange: event => controller.edit(key, event.target.value), ...props}),
    hint && h('p', {className: 'dsh-workspace-mcp-muted'}, t(hint)));
  const owners = view?.status.owners.filter(owner => owner.workspaceId === draft?.workspaceId && owner.serverName === draft?.serverName) || [];
  return h('section', {className: 'dsh-workspace-mcp', 'aria-busy': !!state.busy},
    h('h2', null, t('title')), h('p', null, t('description')), h('p', {className: 'dsh-workspace-mcp-notice'}, t('safety')),
    h('p', {className: 'dsh-workspace-mcp-muted'}, t('installation')),
    state.error && h('p', {role: 'alert', className: 'dsh-workspace-mcp-error'}, t(state.error)),
    state.notice && h('p', {role: 'status'}, t(state.notice)),
    h('div', {className: 'dsh-workspace-mcp-actions'}, h('button', {type: 'button', disabled: !!state.busy, onClick: () => controller.refresh()}, t(state.busy ? 'busy' : 'refresh')),
      state.dirty && h('button', {type: 'button', disabled: !!state.busy, onClick: () => controller.reload()}, t('reload'))),
    !view && h('p', null, t(state.busy ? 'busy' : 'unavailable')),
    view && h('div', {className: 'dsh-workspace-mcp-field'}, h('label', {htmlFor: `${uid}-configuration`}, t('configuration')),
      h('select', {id: `${uid}-configuration`, value: state.selectedId, disabled: !!state.busy, onChange: event => controller.select(event.target.value)},
        h('option', {value: ''}, t('newConfiguration')), view.bindings.map(binding => h('option', {key: binding.id, value: binding.id},
          `${view.workspaces.find(w => w.id === binding.workspaceId)?.title || binding.workspaceId} / ${binding.serverName}`))),
      !view.bindings.length && h('p', {className: 'dsh-workspace-mcp-muted'}, t('empty'))),
    view && !view.workspaces.length && h('p', null, t('noWorkspaces')),
    draft && h('form', {onSubmit: event => {event.preventDefault(); controller.save();}},
      h('fieldset', {className: 'dsh-workspace-mcp-grid', disabled: !!state.busy || !view.workspaces.length},
        h('div', {className: 'dsh-workspace-mcp-field'}, h('label', {htmlFor: `${uid}-workspaceId`}, t('workspace')),
          h('select', {id: `${uid}-workspaceId`, value: draft.workspaceId, disabled: !!state.selectedId, onChange: event => controller.edit('workspaceId', event.target.value)},
            h('option', {value: ''}, t('chooseWorkspace')), view.workspaces.map(workspace => h('option', {key: workspace.id, value: workspace.id}, workspace.title))),
          h('p', {className: 'dsh-workspace-mcp-muted'}, view.workspaces.find(w => w.id === draft.workspaceId)?.path || t('workspaceHint'))),
        field('serverName', 'serverName', null, {disabled: !!state.selectedId, maxLength: 64, autoComplete: 'off'}),
        field('command', 'command', 'pathHint', {autoComplete: 'off', spellCheck: false}), field('cwd', 'cwd', null, {autoComplete: 'off', spellCheck: false}),
        h('div', {className: 'dsh-workspace-mcp-field dsh-workspace-mcp-wide'}, h('label', {htmlFor: `${uid}-args`}, t('args')),
          h('textarea', {id: `${uid}-args`, value: draft.args, spellCheck: false, onChange: event => controller.edit('args', event.target.value)}), h('p', {className: 'dsh-workspace-mcp-muted'}, t('argsHint'))),
        field('projectFile', 'projectFile', null, {autoComplete: 'off', spellCheck: false}),
        h('div', {className: 'dsh-workspace-mcp-field'}, h('label', {htmlFor: `${uid}-identityMode`}, t('identityMode')),
          h('select', {id: `${uid}-identityMode`, value: draft.identityMode, onChange: event => controller.edit('identityMode', event.target.value)},
            h('option', {value: 'strict'}, t('strict')), h('option', {value: 'unverified'}, t('unverified')))),
        h('div', {className: 'dsh-workspace-mcp-field'}, h('label', {htmlFor: `${uid}-validator`}, t('validator')),
          h('select', {id: `${uid}-validator`, value: draft.validator, onChange: event => controller.edit('validator', event.target.value)},
            draft.identityMode === 'unverified' && h('option', {value: ''}, t('noValidator')), h('option', {value: 'phep'}, t('phep')))),
        h('label', {className: 'dsh-workspace-mcp-check'}, h('input', {type: 'checkbox', checked: draft.enabled, onChange: event => controller.edit('enabled', event.target.checked)}), t('enabled'))),
      selected?.hasEnvironment && h('p', {className: 'dsh-workspace-mcp-muted'}, t('environment')),
      state.dirty && h('p', {role: 'status', className: 'dsh-workspace-mcp-muted'}, t('dirty')),
      h('div', {className: 'dsh-workspace-mcp-actions'}, h('button', {type: 'submit', disabled: !!state.busy || !view.workspaces.length}, t('save')),
        h('button', {type: 'button', disabled: !!state.busy || !selected, onClick: () => controller.remove()}, t('remove')))),
    view && h('section', {className: 'dsh-workspace-mcp-status'}, h('h3', null, t('status')),
      h('p', null, t(view.status.state)), selected && h('p', null, t(selected.enabled === false ? 'disabled' : 'configured')),
      view.status.lastError && h('p', {className: 'dsh-workspace-mcp-muted'}, t('routeErrorHistory')),
      h('h3', null, t('remoteIdentity')), !owners.length && h('p', {className: 'dsh-workspace-mcp-muted'}, t('identityUnknown')),
      owners.map(owner => h('p', {key: `${owner.agentId}-${owner.generation}`}, `${t(owner.state) || t('unavailable')} · ${t(owner.identity === 'verified' ? 'verified' : 'unverified')}`)))
  );
}
function requestSchema(method) {
  const id = () => z.string().min(1).max(256), name = () => z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
  const absolute = () => z.string().min(1).max(4096).refine(isAbsolutePath);
  const revision = () => z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
  if (method === 'read') return z.strictObject({});
  if (method === 'removeBinding') return z.strictObject({workspaceId: id(), serverName: name(), expectedRevision: revision()});
  return z.strictObject({workspaceId: id(), expectedRevision: revision(), binding: z.strictObject({
    serverName: name(), command: absolute(), args: z.array(z.string().max(4096)).max(64), cwd: absolute(),
    env: z.record(z.string(), z.string()).optional(), enabled: z.boolean().optional(), identityMode: z.enum(['strict', 'unverified']),
    validator: z.literal('phep').optional(), projectFile: absolute().optional()
  })});
}
// `remove` is a reserved namespace lifecycle method in the native Gateway.
const descriptors = ['read', 'save', 'removeBinding'].map(method => ({
  namespace: 'workspaceMcpSettings', service: 'workspaceMcpSettings', method, id: `${PACKAGE}#workspaceMcpSettings/${method}`,
  invocation: {kind: 'direct'}, parameters: [{name: 'request', wire: 'request', source: 'json', codec: {
    mode: 'strict', typeSymbol: `${PACKAGE}#${method}Request`, create: () => requestSchema(method)
  }}], result: {mode: 'strict', typeSymbol: `${PACKAGE}#View`, create: () => z.json()}
}));
const inject = ['slots', 'locale', 'typert', 'remote'];
async function apply(ctx) {
  const t = ctx.locale.bind(NS);
  ctx.effect(() => ctx.locale.register(NS, {zh, en}), 'workspace-mcp: dictionaries');
  ctx.effect(() => {
    if (typeof document === 'undefined' || document.querySelector(`style[data-plugin-css="${CSS_TOKEN}"]`)) return;
    const tag = document.createElement('style');
    tag.dataset.plugin = '@local/dsh-workspace-mcp'; tag.dataset.pluginCss = CSS_TOKEN; tag.textContent = CSS;
    document.head.appendChild(tag); return () => tag.remove();
  }, 'workspace-mcp: styles');
  const disposeRemote = await ctx.remote.$mount({package: PACKAGE, descriptors});
  ctx.inject(['remote.workspaceMcpSettings'], ready => {
    const mounted = ready || ctx;
    const controller = new WorkspaceMcpController(mounted.remote.workspaceMcpSettings, {t});
    mounted.effect(() => () => controller.dispose(), 'workspace-mcp: controller');
    mounted.slots.inject('settings.section', () => mounted.slots.register({
      name: 'settings.section', id: 'workspace-mcp', order: 35, label: () => t('title'), locale: NS, inject: () => ({t, controller})
    }, WorkspaceMcpPage));
  });
  return disposeRemote;
}
exports.apply = apply;
exports.inject = inject;
exports.NS = NS;
exports.descriptors = descriptors;
exports.locales = {zh, en};
exports.WorkspaceMcpController = WorkspaceMcpController;
exports.WorkspaceMcpPage = WorkspaceMcpPage;
exports.validateDraft = validateDraft;
exports.draftOf = draftOf;
exports.validView = validView;
exports.isAbsolutePath = isAbsolutePath;
