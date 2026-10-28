const React = require('react');
const { z } = require('zod');
const h = React.createElement;
const NS = 'settings.searchIndex';
const CSS = typeof __SEARCH_INDEX_CSS__ === 'string' ? __SEARCH_INDEX_CSS__ : '';
const CSS_TOKEN = '@local/dsh-search-index/settings.css';

const en = {
  title: 'Search index', description: 'Configure the workspace file-path index. Saving or refreshing does not build an index.',
  workspace: 'Workspace', knownWorkspaces: 'Known workspaces', workspacePath: 'Absolute workspace path', openWorkspace: 'Open workspace',
  hostWorkspace: 'The initial workspace is the host working directory, not necessarily this conversation’s workspace.',
  extraRoots: 'Additional roots', extraRootsHint: 'One absolute directory per line, up to 32. The workspace itself is always included.',
  excludes: 'Excluded directories', excludesHint: 'One directory name per line, up to 64; not paths or glob patterns.',
  ttl: 'Index TTL (seconds)', ttlHint: '1–86,400 seconds. Expiry marks the index stale; it does not automatically rebuild it.',
  save: 'Save configuration', refresh: 'Refresh status', rebuild: 'Rebuild index', clear: 'Clear index', cancel: 'Cancel build',
  reading: 'Reading…', saving: 'Saving…', rebuilding: 'Building…', clearing: 'Clearing…', cancelling: 'Cancelling…',
  dirty: 'Unsaved changes. Refreshing status preserves your edits.', saved: 'Configuration saved. Rebuild explicitly to update the indexed roots and exclusions.',
  rebuildNeeded: 'The saved configuration differs from the index. Rebuild to apply it.', readonly: 'Read-only: only the host owner can change index settings.',
  status: 'Index status', indexed: 'Indexed', notIndexed: 'Not indexed', building: 'Build in progress', stale: 'Stale', fresh: 'Fresh',
  matches: 'Configuration matches', differs: 'Configuration differs', configuredRoots: 'Configured roots', actualRoots: 'Actual indexed roots',
  missingRoots: 'Missing roots', none: 'None', fileCount: 'Files', bytes: 'Index size', builtAt: 'Built at', buildMs: 'Build duration',
  updatedAt: 'Status checked at', unavailable: 'Unavailable', seconds: 's', byteUnit: 'bytes',
  sharedIndex: 'Standard and UE tools share this index.', standardNotApplied: 'Standard tool integration is not active:', ueIndex: 'UE tools use this index.',
  discardConfirm: 'Discard unsaved index settings and switch workspace?', clearConfirm: 'Clear the selected workspace’s index? Files and saved configuration will not be deleted.',
  'error.workspace': 'Enter an absolute workspace path without control characters (up to 4,096 characters).',
  'error.roots': 'Additional roots must be absolute paths without control characters (up to 32 paths, 4,096 characters each).',
  'error.excludes': 'Excluded directories must be names, not paths or patterns (up to 64 names, 128 characters each).',
  'error.ttl': 'TTL must be between 1 and 86,400 seconds, with millisecond precision.',
  'error.remote': 'The index request failed.', 'error.response': 'The host returned an invalid index view.'
};
const zh = {
  title: '搜索索引', description: '配置工作区文件路径索引。保存配置和刷新状态都不会自动建立索引。',
  workspace: '工作区', knownWorkspaces: '已知工作区', workspacePath: '工作区绝对路径', openWorkspace: '打开工作区',
  hostWorkspace: '初始工作区是 Host 的工作目录，不一定是当前会话的工作区。',
  extraRoots: '额外索引根目录', extraRootsHint: '每行一个绝对目录路径，最多 32 个；工作区本身始终包含在索引范围内。',
  excludes: '排除目录', excludesHint: '每行一个目录名称，最多 64 个；不能使用路径或 glob 模式。',
  ttl: '索引 TTL（秒）', ttlHint: '范围 1–86,400 秒。过期只标记为陈旧，不会自动重建。',
  save: '保存配置', refresh: '刷新状态', rebuild: '重建索引', clear: '清除索引', cancel: '取消构建',
  reading: '读取中…', saving: '保存中…', rebuilding: '构建中…', clearing: '清除中…', cancelling: '取消中…',
  dirty: '有未保存的更改；刷新状态不会覆盖编辑内容。', saved: '配置已保存；请手动重建以更新实际索引的根目录和排除项。',
  rebuildNeeded: '已保存配置与现有索引不同，请重建以应用配置。', readonly: '只读：仅 Host 所有者可以修改索引设置。',
  status: '索引状态', indexed: '已建立索引', notIndexed: '未建立索引', building: '正在构建', stale: '已过期', fresh: '未过期',
  matches: '配置一致', differs: '配置不一致', configuredRoots: '配置的根目录', actualRoots: '实际已索引根目录',
  missingRoots: '缺失根目录', none: '无', fileCount: '文件数量', bytes: '索引大小', builtAt: '构建时间', buildMs: '构建耗时',
  updatedAt: '状态检查时间', unavailable: '暂无', seconds: '秒', byteUnit: '字节',
  sharedIndex: '标准工具与 UE 工具共享此索引。', standardNotApplied: '标准工具索引接入未生效：', ueIndex: 'UE 工具使用此索引。',
  discardConfirm: '放弃未保存的索引配置并切换工作区？', clearConfirm: '清除所选工作区的索引？不会删除项目文件或已保存配置。',
  'error.workspace': '请输入无控制字符的工作区绝对路径（最多 4,096 个字符）。',
  'error.roots': '额外根目录必须为无控制字符的绝对路径（最多 32 个路径，每个最多 4,096 个字符）。',
  'error.excludes': '排除目录只能填写名称，不能填写路径或模式（最多 64 个名称，每个最多 128 个字符）。',
  'error.ttl': 'TTL 必须为 1–86,400 秒，最多精确到毫秒。',
  'error.remote': '索引请求失败。', 'error.response': 'Host 返回了无效的索引视图。'
};

function isAbsolutePath(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value)
    && (/^[A-Za-z]:[\\/]/.test(value) || /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(value) || /^\/(?!\/)/.test(value));
}
function lines(value) { return [...new Set(value.split(/\r?\n/).map(line => line.trim()).filter(Boolean))]; }
function draftOf(view) {
  return { extraRoots: view.policy.extraRoots.join('\n'), excludes: view.policy.excludes.join('\n'), ttlSeconds: String(view.policy.ttlMs / 1000) };
}
function validateDraft(draft) {
  const extraRoots = lines(draft.extraRoots);
  const excludes = lines(draft.excludes);
  if (extraRoots.length > 32 || extraRoots.some(root => !isAbsolutePath(root))) return { error: 'error.roots' };
  if (excludes.length > 64 || excludes.some(name => name.length > 128 || /[\\/*?{}\[\]!\x00-\x1f\x7f]/.test(name) || name === '.' || name === '..')) return { error: 'error.excludes' };
  const seconds = Number(draft.ttlSeconds);
  const ttlMs = Math.round(seconds * 1000);
  if (!/^\d+(?:\.\d{1,3})?$/.test(draft.ttlSeconds.trim()) || !Number.isFinite(seconds) || ttlMs < 1000 || ttlMs > 86400000) return { error: 'error.ttl' };
  return { policy: { extraRoots, excludes, ttlMs } };
}
function errorMessage(error) {
  if (typeof error === 'string') return error;
  if (error && typeof error.message === 'string') return error.message;
  if (error && typeof error.code === 'string') return error.code;
  return '';
}
function validView(view) {
  return view && typeof view.workspace === 'string' && Number.isInteger(view.revision) && view.policy
    && Array.isArray(view.policy.extraRoots) && Array.isArray(view.policy.excludes) && Number.isFinite(view.policy.ttlMs)
    && ['roots', 'indexedRoots', 'missingRoots', 'knownWorkspaces'].every(key => Array.isArray(view[key]));
}

/** A single-file external store; stale requests cannot change a new workspace or a retired page. */
class SearchIndexController {
  constructor(remote, options = {}) {
    this.remote = remote;
    this.confirm = options.confirm || (message => typeof window !== 'undefined' && window.confirm(message));
    this.t = options.t || (key => en[key] || key);
    // Browser Web-IDL timers require Window as their receiver. Never save a
    // native timer on the controller then invoke it as this.setTimer(...).
    // Node timers accept that call shape, which previously hid the UI crash.
    this.setTimer = options.setInterval || ((callback, ms) => globalThis.setInterval(callback, ms));
    this.clearTimer = options.clearInterval || (handle => globalThis.clearInterval(handle));
    this.pollMs = options.pollMs === undefined ? 5000 : options.pollMs;
    this.now = options.now || Date.now;
    this.listeners = new Set();
    this.requests = new Set();
    this.epoch = 0;
    this.serial = 0;
    this.disposed = false;
    this.timer = null;
    this.state = { workspace: '', pathInput: '', knownWorkspaces: [], view: null, draft: null, baseDraft: null,
      expectedRevision: null, dirty: false, busy: null, error: null, notice: null, updatedAt: null };
    this.subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
    this.getSnapshot = () => this.state;
  }
  update(patch) {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  activate() {
    if (this.disposed) return () => {};
    if (this.timer !== null) this.clearTimer(this.timer);
    this.refresh();
    if (this.pollMs > 0) this.timer = this.setTimer(() => { if (!this.state.busy) this.refresh(true); }, this.pollMs);
    return () => this.deactivate();
  }
  deactivate() {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    this.invalidate();
    this.update({ busy: null });
  }
  invalidate() {
    this.epoch += 1;
    this.serial += 1;
    for (const request of this.requests) request.abort();
    this.requests.clear();
  }
  dispose() { this.deactivate(); this.disposed = true; this.listeners.clear(); }
  edit(field, value) {
    if (!this.state.draft || this.state.busy || this.state.view.writable !== true || !['extraRoots', 'excludes', 'ttlSeconds'].includes(field)) return;
    const draft = { ...this.state.draft, [field]: value };
    const dirty = Object.keys(draft).some(key => draft[key] !== this.state.baseDraft[key]);
    this.update({ draft, dirty, error: null, notice: null });
  }
  editWorkspacePath(pathInput) { if (!this.state.busy) this.update({ pathInput, error: null }); }
  async selectWorkspace(value) {
    if (this.disposed || (this.state.busy && this.state.busy !== 'read')) return false;
    const workspace = String(value).trim();
    if (!isAbsolutePath(workspace)) { this.update({ error: { key: 'error.workspace' } }); return false; }
    if (workspace === this.state.workspace) { this.update({ pathInput: workspace }); return true; }
    const epoch = this.epoch;
    if (this.state.dirty && !await this.confirm(this.t('discardConfirm'))) return false;
    if (this.disposed || epoch !== this.epoch) return false;
    this.invalidate();
    this.update({ workspace, pathInput: workspace, view: null, draft: null, baseDraft: null, expectedRevision: null,
      dirty: false, busy: null, error: null, notice: null, updatedAt: null });
    return this.refresh();
  }
  accept(view, resetDraft, operation) {
    const dirty = this.state.dirty;
    const patch = { view, workspace: view.workspace,
      knownWorkspaces: [...new Set([...view.knownWorkspaces, view.workspace])], updatedAt: this.now() };
    if (!this.state.view || this.state.pathInput === this.state.workspace) patch.pathInput = view.workspace;
    if (resetDraft || !dirty) {
      patch.draft = draftOf(view);
      patch.baseDraft = patch.draft;
      patch.dirty = false;
      patch.expectedRevision = view.revision;
    }
    if (operation === 'save') patch.notice = 'saved';
    if (operation === 'rebuild' || operation === 'clear') patch.notice = null;
    this.update(patch);
  }
  async request(method, request, options = {}) {
    if (this.disposed || (this.state.busy && !(method === 'cancel' && this.state.busy === 'rebuild'))) return false;
    const epoch = this.epoch;
    const serial = ++this.serial;
    const controller = new AbortController();
    this.requests.add(controller);
    this.update({ busy: method, ...(options.background ? {} : { error: null }),
      ...(method === 'rebuild' && this.state.view ? { view: { ...this.state.view, building: true } } : {}) });
    try {
      const response = await (method === 'rebuild'
        ? this.remote[method](request, controller.signal) : this.remote[method](request));
      if (this.disposed || epoch !== this.epoch || serial !== this.serial) return false;
      if (!response || response.ok !== true) {
        this.update({ error: { key: 'error.remote', detail: errorMessage(response && response.error) } });
        return false;
      }
      if (!validView(response.value)) { this.update({ error: { key: 'error.response' } }); return false; }
      this.accept(response.value, method === 'save', method);
      if (method === 'cancel') for (const pending of this.requests) if (pending !== controller) pending.abort();
      return true;
    } catch (error) {
      if (!this.disposed && epoch === this.epoch && serial === this.serial && error.name !== 'AbortError')
        this.update({ error: { key: 'error.remote', detail: errorMessage(error) } });
      return false;
    } finally {
      this.requests.delete(controller);
      if (!this.disposed && epoch === this.epoch && serial === this.serial) this.update({ busy: null });
    }
  }
  refresh(background = false) {
    return this.request('read', this.state.workspace ? { workspace: this.state.workspace } : {}, { background });
  }
  save() {
    const state = this.state;
    if (state.busy || !state.draft || !state.dirty || state.view.writable !== true) return Promise.resolve(false);
    const checked = validateDraft(state.draft);
    if (checked.error) { this.update({ error: { key: checked.error } }); return Promise.resolve(false); }
    return this.request('save', { workspace: state.workspace, expectedRevision: state.expectedRevision, policy: checked.policy });
  }
  rebuild() {
    const state = this.state;
    if (!state.view || state.view.writable !== true || state.dirty || state.busy || state.view.building) return Promise.resolve(false);
    return this.request('rebuild', { workspace: state.workspace });
  }
  async clear() {
    const state = this.state;
    if (!state.view || state.view.writable !== true || state.dirty || state.busy || state.view.building || !state.view.indexed) return false;
    const epoch = this.epoch;
    if (!await this.confirm(this.t('clearConfirm')) || this.disposed || epoch !== this.epoch || this.state.workspace !== state.workspace || this.state.busy || this.state.dirty) return false;
    return this.request('clear', { workspace: state.workspace });
  }
  cancel() {
    const state = this.state;
    if (!state.view || state.view.writable !== true || (state.busy && state.busy !== 'rebuild') || (!state.view.building && state.busy !== 'rebuild')) return Promise.resolve(false);
    return this.request('cancel', { workspace: state.workspace });
  }
}

function formatBytes(bytes, t) {
  if (!Number.isFinite(bytes)) return t('unavailable');
  if (bytes < 1024) return `${bytes} ${t('byteUnit')}`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(1)} ${units[unit]}`;
}
function timestamp(value, t) {
  if (value === null || value === undefined) return t('unavailable');
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? t('unavailable') : date.toLocaleString();
}
function RootList({ title, values, t, missing }) {
  return h('div', { className: 'dsh-search-index-roots' }, h('h3', null, title),
    values.length ? h('ul', null, values.map(value => h('li', { key: value, className: missing ? 'dsh-search-index-missing' : undefined }, value))) : h('p', { className: 'dsh-search-index-muted' }, t('none')));
}
function IndexPage({ t, controller }) {
  const state = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const id = React.useId();
  React.useEffect(() => controller.activate(), [controller]);
  const view = state.view;
  const busy = Boolean(state.busy);
  const writable = view && view.writable === true;
  const editDisabled = busy || !writable;
  const buildActive = Boolean(view && view.building) || state.busy === 'rebuild';
  const draft = state.draft || { extraRoots: '', excludes: '', ttlSeconds: '' };
  const labelInput = (name, label, hint, input) => h('div', { className: 'dsh-search-index-field' },
    h('label', { htmlFor: `${id}-${name}` }, t(label)), input, h('p', { id: `${id}-${name}-hint`, className: 'dsh-search-index-muted' }, t(hint)));
  const buttons = [
    h('button', { key: 'save', type: 'button', disabled: editDisabled || !state.dirty, onClick: () => controller.save() }, t(state.busy === 'save' ? 'saving' : 'save')),
    h('button', { key: 'refresh', type: 'button', disabled: busy, onClick: () => controller.refresh() }, t(state.busy === 'read' ? 'reading' : 'refresh')),
    h('button', { key: 'rebuild', type: 'button', disabled: !writable || busy || state.dirty || buildActive, onClick: () => controller.rebuild() }, t(state.busy === 'rebuild' ? 'rebuilding' : 'rebuild')),
    h('button', { key: 'clear', type: 'button', className: 'dsh-search-index-danger', disabled: !writable || busy || state.dirty || buildActive || !view.indexed, onClick: () => controller.clear() }, t(state.busy === 'clear' ? 'clearing' : 'clear')),
    h('button', { key: 'cancel', type: 'button', disabled: !writable || !buildActive || (busy && state.busy !== 'rebuild'), onClick: () => controller.cancel() }, t(state.busy === 'cancel' ? 'cancelling' : 'cancel'))
  ];
  const statuses = view ? [t(view.indexed ? 'indexed' : 'notIndexed'), ...(buildActive ? [t('building')] : []),
    ...(view.indexed ? [t(view.stale ? 'stale' : 'fresh'), t(view.configurationMatches ? 'matches' : 'differs')] : [])] : [];
  const meta = view && view.meta;
  const integration = view && view.integration;
  return h('section', { className: 'dsh-search-index', 'aria-labelledby': `${id}-title` },
    h('h2', { id: `${id}-title` }, t('title')),
    h('p', { className: 'dsh-search-index-muted' }, t('description')),
    h('div', { className: 'dsh-search-index-field' }, h('label', { htmlFor: `${id}-known` }, t('knownWorkspaces')),
      h('select', { id: `${id}-known`, value: state.workspace, disabled: busy || !state.knownWorkspaces.length, onChange: event => controller.selectWorkspace(event.target.value), 'aria-describedby': `${id}-workspace-hint` },
        !state.workspace && h('option', { value: '' }, t('workspace')), state.knownWorkspaces.map(workspace => h('option', { key: workspace, value: workspace }, workspace))),
      h('p', { id: `${id}-workspace-hint`, className: 'dsh-search-index-muted' }, t('hostWorkspace'))),
    h('form', { className: 'dsh-search-index-workspace', onSubmit: event => { event.preventDefault(); controller.selectWorkspace(state.pathInput); } },
      h('label', { htmlFor: `${id}-path` }, t('workspacePath')),
      h('div', { className: 'dsh-search-index-inline' }, h('input', { id: `${id}-path`, type: 'text', value: state.pathInput, disabled: busy, spellCheck: false, autoComplete: 'off', onChange: event => controller.editWorkspacePath(event.target.value), 'aria-invalid': state.error && state.error.key === 'error.workspace' ? true : undefined }),
        h('button', { type: 'submit', disabled: busy || !state.pathInput.trim() }, t('openWorkspace')))),
    view && h('p', { className: 'dsh-search-index-selected' }, h('strong', null, `${t('workspace')}: `), view.workspace),
    view && !writable && h('p', { role: 'status', className: 'dsh-search-index-notice' }, t('readonly')),
    state.error && h('p', { role: 'alert', className: 'dsh-search-index-error' }, t(state.error.key), state.error.detail ? ` ${state.error.detail}` : ''),
    state.dirty && h('p', { role: 'status', className: 'dsh-search-index-notice' }, t('dirty')),
    state.notice && h('p', { role: 'status', className: 'dsh-search-index-notice' }, t(state.notice)),
    view && view.indexed && !view.configurationMatches && h('p', { className: 'dsh-search-index-notice' }, t('rebuildNeeded')),
    h('fieldset', { disabled: editDisabled, className: 'dsh-search-index-policy', 'aria-busy': busy },
      h('legend', { className: 'dsh-search-index-sr-only' }, t('save')),
      labelInput('extra', 'extraRoots', 'extraRootsHint', h('textarea', { id: `${id}-extra`, rows: 4, value: draft.extraRoots, spellCheck: false, 'aria-describedby': `${id}-extra-hint`, 'aria-invalid': state.error && state.error.key === 'error.roots' ? true : undefined, onChange: event => controller.edit('extraRoots', event.target.value) })),
      labelInput('excludes', 'excludes', 'excludesHint', h('textarea', { id: `${id}-excludes`, rows: 4, value: draft.excludes, spellCheck: false, 'aria-describedby': `${id}-excludes-hint`, 'aria-invalid': state.error && state.error.key === 'error.excludes' ? true : undefined, onChange: event => controller.edit('excludes', event.target.value) })),
      labelInput('ttl', 'ttl', 'ttlHint', h('input', { id: `${id}-ttl`, type: 'number', min: 1, max: 86400, step: 0.001, inputMode: 'decimal', value: draft.ttlSeconds, 'aria-describedby': `${id}-ttl-hint`, 'aria-invalid': state.error && state.error.key === 'error.ttl' ? true : undefined, onChange: event => controller.edit('ttlSeconds', event.target.value) }))),
    h('div', { className: 'dsh-search-index-actions', 'aria-busy': busy }, buttons),
    h('div', { className: 'dsh-search-index-status', 'aria-labelledby': `${id}-status`, 'aria-busy': busy }, h('h3', { id: `${id}-status` }, t('status')),
      h('p', { role: 'status', className: 'dsh-search-index-status-labels' }, statuses.length ? statuses.map(label => h('span', { key: label }, label)) : t(state.busy === 'read' ? 'reading' : 'unavailable')),
      integration && h('p', { className: 'dsh-search-index-muted' }, integration.standard && integration.standard.applied ? t('sharedIndex')
        : `${integration.ue ? t('ueIndex') + ' ' : ''}${t('standardNotApplied')} ${errorMessage(integration.standard && integration.standard.reason) || t('unavailable')}`),
      h('dl', { className: 'dsh-search-index-metadata' }, [
        ['fileCount', meta && Number.isFinite(meta.fileCount) ? meta.fileCount.toLocaleString() : t('unavailable')],
        ['bytes', formatBytes(meta && meta.bytes, t)], ['builtAt', timestamp(meta && meta.builtAt, t)],
        ['buildMs', meta && Number.isFinite(meta.buildMs) ? `${(meta.buildMs / 1000).toFixed(3)} ${t('seconds')}` : t('unavailable')],
        ['updatedAt', timestamp(state.updatedAt, t)]
      ].map(([key, value]) => h('div', { key }, h('dt', null, t(key)), h('dd', null, value)))),
      view && h('div', { className: 'dsh-search-index-root-grid' }, h(RootList, { title: t('configuredRoots'), values: view.roots, t }),
        h(RootList, { title: t('actualRoots'), values: view.indexedRoots, t }), h(RootList, { title: t('missingRoots'), values: view.missingRoots, t, missing: true }))));
}

const REMOTE_PACKAGE = '@local/dsh-search-index/settings';
// The Gateway client requires strict input codecs. Host validation remains authoritative.
function requestSchema(method) {
  const workspace = () => z.string().min(1).max(4096);
  if (method === 'read') return z.strictObject({ workspace: workspace().optional() });
  if (method === 'save') return z.strictObject({
    workspace: workspace(), expectedRevision: z.number().int().min(0),
    policy: z.strictObject({ extraRoots: z.array(z.string()).max(32), excludes: z.array(z.string()).max(64),
      ttlMs: z.number().int().min(1000).max(86400000) })
  });
  return z.strictObject({ workspace: workspace() });
}
const descriptors = ['read', 'save', 'rebuild', 'clear', 'cancel'].map(method => ({
  namespace: 'searchIndexSettings', service: 'searchIndexSettings', method,
  id: `${REMOTE_PACKAGE}#searchIndexSettings/${method}`,
  invocation: { kind: 'direct' },
  parameters: [{ name: 'request', wire: 'request', source: 'json', codec: {
    mode: 'strict', typeSymbol: `${REMOTE_PACKAGE}#${method}Request`, create: () => requestSchema(method)
  } }],
  result: { mode: 'strict', typeSymbol: `${REMOTE_PACKAGE}#View`, create: () => z.json() },
  ...(method === 'rebuild' ? { cancellation: { parameter: 'signal' } } : {})
}));
const inject = ['slots', 'locale', 'typert', 'remote'];
async function apply(ctx) {
  const t = ctx.locale.bind(NS);
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'search-index: dictionaries');
  ctx.effect(() => {
    if (typeof document === 'undefined' || document.querySelector(`style[data-plugin-css="${CSS_TOKEN}"]`)) return;
    const tag = document.createElement('style');
    tag.dataset.plugin = '@local/dsh-search-index';
    tag.dataset.pluginCss = CSS_TOKEN;
    tag.textContent = CSS;
    document.head.appendChild(tag);
    return () => tag.remove();
  }, 'search-index: styles');
  // $mount both registers Typert descriptors and installs remote.<namespace> services.
  // Registering only typert.remotes would leave the following injection pending forever.
  const disposeRemote = await ctx.remote.$mount({ package: REMOTE_PACKAGE, descriptors });
  ctx.inject(['remote.searchIndexSettings'], ready => {
    const mounted = ready || ctx;
    const controller = new SearchIndexController(mounted.remote.searchIndexSettings, { t });
    mounted.effect(() => () => controller.dispose(), 'search-index: settings controller');
    // The installed settings shell declares settings.section, not settings.item.
    mounted.slots.inject('settings.section', () => mounted.slots.register({
      name: 'settings.section', id: 'search-index', order: 25, label: () => t('title'), locale: NS,
      inject: () => ({ t, controller })
    }, IndexPage));
  });
  return disposeRemote;
}
exports.apply = apply;
exports.inject = inject;
exports.NS = NS;
exports.SearchIndexController = SearchIndexController;
exports.IndexPage = IndexPage;
exports.validateDraft = validateDraft;
exports.isAbsolutePath = isAbsolutePath;
exports.descriptors = descriptors;
exports.locales = { zh, en };
