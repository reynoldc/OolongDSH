/**
 * @tencent/dsh-plugin-taihu-oauth — browser half（设置面板 UI）。
 *
 * 在 DSH 设置面板注册「太湖认证」页面：
 *  - 每台 MCP 服务器一张卡：URL / serverName / 启用、连接状态、token 到期、连/断、删除
 *  - 「添加服务器」按钮：在 settings.mcpServers 末尾追加一行
 *  - 「刷新全部」按钮：批量取服务器状态
 *  - 配置写入走 DSH configForms（dsh ≥0.1.7 的表单服务），不绕过
 *  - 连接/断开走宿主 /taihu-oauth/api/*（与 dsh-better-sidebar 同款信任围栏）
 */
window.__ModuleLoader__.load({
  id: '@tencent/dsh-plugin-taihu-oauth',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
    var react = require('react');
    var React = react;
    var jsxRuntime = require('react/jsx-runtime');
    var primitives = require('@deepseek-ai/dsh-client-ui-primitives');

    /* ── 常量 ─────────────────────────────────────────────── */

    var NS = 'taihu-oauth';
    var API_PREFIX = '/taihu-oauth/api';
    var PROGRESS_POLL_MS = 800;
    var SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
    // 与宿主 CALLBACK_ROUTE_PATH 保持一致（remote 模式的公网回调路径）
    var CALLBACK_PATH = '/taihu-oauth/callback';

    var PHASE_LABELS = {
      idle: '空闲',
      discovering: '发现授权服务器',
      registering: '动态注册客户端',
      authorizing: '等待授权（请在浏览器完成太湖认证）',
      exchanging: '交换 token',
      mounted: '已连接',
      error: '失败',
    };

    // 这些阶段里宿主的授权流程还在跑（remote 模式下 connect 已提前返回，进度靠轮询跟进）
    var ACTIVE_PHASES = { discovering: true, registering: true, authorizing: true, exchanging: true };

    /* ── 宿主 API ─────────────────────────────────────────── */

    function apiCall(method, args) {
      return fetch(API_PREFIX + '/' + method, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ args: args || {} }),
      }).then(function (response) {
        return response.json().then(function (body) {
          if (!response.ok) throw new Error((body && body.error) || ('宿主 API HTTP ' + response.status));
          if (!body.ok || !body.result) throw new Error((body && body.result && body.result.message) || (body && body.error) || '宿主 API 调用失败');
          return body.result;
        });
      });
    }

    /* ── 状态 ─────────────────────────────────────────────── */

    function createTaihuController(scope) {
      var listeners = [];
      var state = {
        available: false,
        writable: false,
        mode: 'local',          // 'local' | 'remote'
        publicBaseUrl: '',
        servers: [], // 由 settings.mcpServers + 动态状态合并而成
        lastError: null,
      };
      var disposed = false;
      var pollTimer = null;

      function publish() {
        if (disposed) return;
        // 复制一份以容忍监听器内部对 listeners 的增删（snapshot 遍历过程中变更）
        for (var i = 0; i < listeners.length; i++) {
          try { listeners[i](state); } catch (e) { console.error('[taihu-oauth] listener threw:', e); }
        }
        syncProgressPoll();
      }
      function merge(patch) {
        var keys = Object.keys(patch);
        if (keys.length === 1 && keys[0] === 'servers') {
          state = { ...state, servers: patch.servers };
        } else {
          state = { ...state, ...patch };
        }
        publish();
      }
      function mergeServer(id, patch) {
        var next = state.servers.map(function (s) {
          return s.id === id ? Object.assign({}, s, patch) : s;
        });
        state = { ...state, servers: next };
        publish();
      }

      // FNV-1a 32-bit → 12-hex：浏览器侧本地缓存的稳定 key。host 端 serverId 走 sha1，
      // 不可直接互相比较——所以我们另外维护「浏览器 key → host id」映射，
      // 用 host 返回的 status.servers[].id 当跨边界 ID。
      function localIdFor(url, serverName) {
        var hash = 2166136261 >>> 0;
        var input = url + '|' + serverName;
        for (var i = 0; i < input.length; i++) {
          hash = ((hash ^ input.charCodeAt(i)) * 16777619) >>> 0;
        }
        var hex = '';
        for (var j = 0; j < 6; j++) {
          var byte = (hash >>> (j * 4)) & 0xf;
          hex = byte.toString(16) + hex;
        }
        while (hex.length < 12) hex = '0' + hex;
        return hex;
      }
      // 浏览器本地 key → host 端 sha1 serverId；host 收到 apiCall 时按它寻址。
      var hostIdByLocal = Object.create(null);

      function refreshScope() {
        var snap = scope.getSnapshot();
        var value = snap.value || {};
        merge({
          available: snap.status === 'ready',
          writable: snap.writable,
          mode: value.mode === 'remote' ? 'remote' : 'local',
          publicBaseUrl: typeof value.publicBaseUrl === 'string' ? value.publicBaseUrl : '',
          patToken: typeof value.patToken === 'string' ? value.patToken : '',
        });
        var stored = Array.isArray(value.mcpServers) ? value.mcpServers : [];
        var previous = {};
        for (var i = 0; i < state.servers.length; i++) previous[state.servers[i].id] = state.servers[i];
        var next = stored.map(function (s) {
          var id = localIdFor(s.url || '', s.serverName || '');
          var prev = previous[id];
          return {
            id: id,
            hostId: (prev && prev.hostId) || hostIdByLocal[id] || null,
            url: s.url || '',
            serverName: s.serverName || '',
            enabled: s.enabled !== false,
            authMode: s.authMode === 'pat' ? 'pat' : 'taihu',
            token: typeof s.token === 'string' ? s.token : '',
            connected: !!(prev && prev.connected),
            needsReauth: !!(prev && prev.needsReauth),
            expiresAt: prev ? prev.expiresAt : null,
            phase: prev ? prev.phase : 'idle',
            phaseLabel: prev ? prev.phaseLabel : '',
            message: prev ? prev.message : '',
            error: prev ? prev.error : null,
            busy: prev ? prev.busy : false,
            authorizeUrl: prev ? prev.authorizeUrl || null : null,
          };
        });
        state = { ...state, servers: next };
        publish();
      }

      function applyStatusSnapshot(snapshot) {
        var detail = (snapshot && snapshot.detail) || {};
        var list = Array.isArray(detail.servers) ? detail.servers : [];
        // 即使 list 为空也要清掉过期映射（避免重命名/删除后缓存错位）
        var prev = {};
        for (var i = 0; i < state.servers.length; i++) prev[state.servers[i].id] = state.servers[i];
        if (list.length === 0) return;
        var next = list.map(function (it) {
          var id = localIdFor(it.url || '', it.serverName || '');
          // 关键修复：使用 host 端返回的 it.id（sha1 12-hex）作为跨边界 ID，
          // 这样 connect/disconnect 时 apiCall('connect', {id: hostId}) 宿主能解析。
          if (it.id) hostIdByLocal[id] = it.id;
          var p = prev[id] || {};
          return {
            id: id,
            hostId: it.id || ((p && p.hostId) || null),
            url: it.url || '',
            serverName: it.serverName || '',
            enabled: it.enabled !== false,
            // 认证方式与令牌以配置为准（host status 也带 authMode；token 只在配置里）
            authMode: it.authMode === 'pat' ? 'pat' : (p.authMode || 'taihu'),
            token: typeof p.token === 'string' ? p.token : '',
            connected: !!it.connected,
            needsReauth: !!it.needsReauth,
            expiresAt: it.expiresAt || null,
            phase: p.phase || 'idle',
            phaseLabel: p.phaseLabel || '',
            message: p.message || '',
            error: p.error || null,
            busy: p.busy || false,
            // 宿主 status 也带 authorizeUrl（等待远程授权时）——没有则沿用本地缓存
            authorizeUrl: it.authorizeUrl || p.authorizeUrl || null,
          };
        });
        state = { ...state, servers: next };
        publish();
      }

      function refreshStatus() {
        return apiCall('status').then(applyStatusSnapshot).catch(function (error) {
          merge({ lastError: '读取状态失败：' + error.message });
        });
      }

      function refreshProgressFor(id) {
        return apiCall('progress').then(function (result) {
          var detail = (result && result.detail) || {};
          var prog = (detail.progress || {})[id];
          var connected = (detail.connected || {})[id];
          var patch = {};
          if (prog) {
            patch.phase = prog.phase || 'idle';
            patch.phaseLabel = PHASE_LABELS[prog.phase] || prog.phase;
            patch.message = prog.message || '';
            patch.error = prog.error || null;
            // remote 模式：宿主把授权链接挂在 authorizing 阶段的进度上（宿主打不开浏览器）
            patch.authorizeUrl = prog.authorizeUrl || null;
          } else if (connected === true) {
            patch.phase = 'mounted';
            patch.phaseLabel = PHASE_LABELS.mounted;
          } else if (connected === 'needs-reauth') {
            patch.phase = 'idle';
            patch.phaseLabel = '需重新授权';
          }
          if (connected === true) { patch.connected = true; patch.needsReauth = false; }
          else if (connected === 'needs-reauth') { patch.connected = false; patch.needsReauth = true; }
          else if (connected === false) { patch.connected = false; patch.needsReauth = false; }
          if (Object.keys(patch).length > 0) mergeServer(id, patch);
        }).catch(function () { /* silent */ });
      }

      function startProgressPoll() {
        if (pollTimer !== null) return;
        pollTimer = setInterval(function () {
          apiCall('progress').then(function () {
            var ids = state.servers.map(function (s) { return s.id; });
            for (var i = 0; i < ids.length; i++) refreshProgressFor(ids[i]);
          }).catch(function () { /* silent */ });
        }, PROGRESS_POLL_MS);
      }
      function stopProgressPoll() {
        if (pollTimer !== null) { clearInterval(pollTimer); pollTimer = null; }
      }
      // 轮询条件：有请求在飞（busy），或某台服务器正处在授权链路的中间阶段。
      // remote 模式 connect 立即返回，busy 会立刻落回 false，所以必须看 phase——
      // 否则「等待浏览器授权」期间就不再取进度，面板也就拿不到授权链接与最终结果。
      function needsProgressPoll() {
        return state.servers.some(function (s) {
          return s.busy || ACTIVE_PHASES[s.phase] === true;
        });
      }
      function syncProgressPoll() {
        if (disposed) { stopProgressPoll(); return; }
        if (needsProgressPoll()) startProgressPoll();
        else stopProgressPoll();
      }

      function connectOne(id) {
        var srv = state.servers.find(function (s) { return s.id === id });
        if (!srv || srv.busy) return Promise.resolve();
        mergeServer(id, { busy: true, phase: 'discovering', phaseLabel: '', message: '', error: null, authorizeUrl: null });
        refreshProgressFor(id);
        var args = srv.hostId ? { id: srv.hostId } : { url: srv.url, serverName: srv.serverName };
        // remote 模式下宿主立刻返回（附授权链接），之后阶段靠 publish→syncProgressPoll 的轮询跟进
        return apiCall('connect', args).then(function (result) {
          var detail = result.detail || {};
          mergeServer(id, { busy: false, message: result.message || '', authorizeUrl: detail.authorizeUrl || null });
          return refreshStatus();
        }).catch(function (error) {
          mergeServer(id, { busy: false, error: error.message });
        }).finally(function () {
          mergeServer(id, { busy: false });
          refreshProgressFor(id);
        });
      }

      function disconnectOne(id) {
        var srv = state.servers.find(function (s) { return s.id === id });
        if (!srv || srv.busy) return Promise.resolve();
        mergeServer(id, { busy: true });
        var args = srv.hostId ? { id: srv.hostId } : { url: srv.url, serverName: srv.serverName };
        return apiCall('disconnect', args).then(function (result) {
          mergeServer(id, { busy: false, message: result.message || '', connected: false, needsReauth: false });
          return refreshStatus();
        }).catch(function (error) {
          mergeServer(id, { busy: false, error: error.message });
        });
      }

      function refreshAll() {
        refreshScope();
        // 顺带取一次进度：刷新页面（或中途打开面板）时也能重新拿回「等待授权」的链接与阶段
        return refreshStatus().then(function () {
          var ids = state.servers.map(function (s) { return s.id; });
          return Promise.all(ids.map(refreshProgressFor));
        });
      }

      // 数组 patch：把当前 servers（除去动态状态）作为对象数组写回。
      // authMode / token 必须一并写回，否则只改一个字段会把手动令牌模式抹掉。
      function toStorableItem(s) {
        return {
          url: s.url,
          serverName: s.serverName,
          enabled: s.enabled !== false,
          authMode: s.authMode === 'pat' ? 'pat' : 'taihu',
          token: typeof s.token === 'string' ? s.token : '',
        };
      }
      function toStorable(list) {
        return list.map(toStorableItem);
      }
      function setServers(storable) {
        // 0.1.7 起 set/mutate 返回 boolean：false = 主机拒绝（revision 冲突、字段非 volatile、
        // memory 模式等）；传输层失败才 reject。两者都要给出可见反馈。
        return Promise.resolve(scope.set('mcpServers', storable)).then(function (accepted) {
          if (accepted === false) {
            merge({ lastError: '保存被主机拒绝（配置可能已被外部修改，请刷新后重试）' });
            return false;
          }
          if (state.lastError) merge({ lastError: null });
          return true;
        }).catch(function (error) {
          merge({ lastError: '保存服务器列表失败：' + (error && error.message ? error.message : error) });
          return false;
        }).then(function (ok) {
          refreshScope();
          return ok;
        });
      }
      function addServer(url, serverName, enabled, authMode, token) {
        var storable = toStorable(state.servers);
        storable.push({
          url: url,
          serverName: serverName,
          enabled: enabled !== false,
          authMode: authMode === 'pat' ? 'pat' : 'taihu',
          token: typeof token === 'string' ? token.trim() : '',
        });
        return setServers(storable);
      }
      function updateServer(id, patch) {
        var storable = state.servers.map(function (s) {
          var merged = s.id === id ? Object.assign({}, s, patch) : s;
          return toStorableItem(merged);
        });
        return setServers(storable);
      }
      function removeServer(id) {
        var storable = state.servers.filter(function (s) { return s.id !== id; }).map(toStorableItem);
        return setServers(storable);
      }

      // 单个标量字段（mode / publicBaseUrl）的写入：与 setServers 同样的三分支处理
      function setField(key, value, label) {
        return Promise.resolve(scope.set(key, value)).then(function (accepted) {
          if (accepted === false) {
            merge({ lastError: '保存「' + label + '」被主机拒绝（配置可能已被外部修改，请刷新后重试）' });
            return false;
          }
          if (state.lastError) merge({ lastError: null });
          return true;
        }).catch(function (error) {
          merge({ lastError: '保存「' + label + '」失败：' + (error && error.message ? error.message : error) });
          return false;
        }).then(function (ok) {
          refreshScope();
          return ok;
        });
      }
      function setMode(next) {
        if (next !== 'local' && next !== 'remote') return Promise.resolve(false);
        if (next === state.mode) return Promise.resolve(true);
        // 只写模式本身：公网入口地址**不替用户猜**——每个部署的入口都不一样，
        // 猜错（比如按当前页面来源写成内网地址/别名域名）会静默注册出错的回调地址。
        return setField('mode', next, '授权模式');
      }
      function setPublicBaseUrl(next) {
        var value = String(next || '').trim().replace(/\/+$/, '');
        if (value === state.publicBaseUrl) return Promise.resolve(true);
        return setField('publicBaseUrl', value, '公网入口地址');
      }
      /** 全局默认令牌（所有「手动令牌」服务器共用；每台也可单独覆盖）。 */
      function setPatToken(next) {
        var value = String(next || '').trim();
        if (value === state.patToken) return Promise.resolve(true);
        return setField('patToken', value, '默认令牌');
      }

      // 关键修复：原代码用 Set 装 listeners 但 publish 用 [i] 遍历（永远不工作）；
      // 后续又把 subscribe 注册的 listener 写到独立的 listenersArr，与 publish 通知的
      // listeners 完全脱钩——导致 useSyncExternalStore 收不到任何状态变更通知，
      // 所有按钮 onClick（connect/disconnect/add/update/remove）执行成功但 UI 不刷新。
      // 修复：去掉重复的 listenersArr，统一使用 listeners（与 publish 同一数组）。
      var subscribeRef = null;
      var controller = {
        getSnapshot: function () { return state; },
        subscribe: function (fn) {
          listeners.push(fn);
          subscribeRef = function () {
            for (var i = 0; i < listeners.length; i++) if (listeners[i] === fn) { listeners.splice(i, 1); return; }
          };
          return subscribeRef;
        },
        actions: {
          refresh: refreshAll,
          connect: connectOne,
          disconnect: disconnectOne,
          add: addServer,
          update: updateServer,
          remove: removeServer,
          setMode: setMode,
          setPublicBaseUrl: setPublicBaseUrl,
          setPatToken: setPatToken,
        },
        start: function () { refreshScope(); refreshStatus(); },
        dispose: function () {
          disposed = true;
          stopProgressPoll();
          listeners.length = 0;
        },
      };
      // 复用 subscribeRef 的取消注册
      var origSubscribe = controller.subscribe;
      controller.subscribe = function (fn) {
        var off = origSubscribe(fn);
        return function () { off(); };
      };

      scope.subscribe(function () { refreshScope(); });
      return controller;
    }

    /* ── UI ───────────────────────────────────────────────── */

    // 全部颜色走宿主 --dsw-alias-* 语义 token，亮/暗主题由宿主翻转，本插件不出现写死色值。
    // 尺寸与几何对齐官方设置页（settings-models / plugin-inventory）：0.5px hairline、
    // --dsw-radius-* 圆角、28px 小号控件、760px 内容宽。
    var css = [
      '.dsh-taihu-section{max-width:760px;width:100%;display:flex;flex-direction:column;gap:14px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}',
      '.dsh-taihu-title{margin:0;font-size:16px;font-weight:500;line-height:24px}',
      '.dsh-taihu-intro{margin:0;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px}',
      '.dsh-taihu-list{display:flex;flex-direction:column;gap:10px}',
      '.dsh-taihu-empty{border:0.5px dashed var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-bg-module-platform);padding:18px;text-align:center;color:var(--dsw-alias-label-tertiary)}',

      // 卡片：填充/描边复用官方设置卡片 token（body 层定义为 bg-layer-2 / border-l4），
      // 因此暗色下卡片比输入框亮、输入框沉一层，层次天然成立。
      '.dsh-taihu-server{border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);padding:12px 14px;display:flex;flex-direction:column;gap:12px}',
      '.dsh-taihu-server-head{display:flex;align-items:center;gap:10px;min-width:0}',
      '.dsh-taihu-server-identity{display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto}',
      '.dsh-taihu-server-name{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-taihu-server-actions{margin-left:auto;display:inline-flex;align-items:center;gap:4px;flex:none}',

      '.dsh-taihu-fields{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr) auto;gap:10px;align-items:end}',
      '.dsh-taihu-field{display:flex;flex-direction:column;gap:6px;min-width:0}',
      '.dsh-taihu-field-label{color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:500;line-height:18px}',
      '.dsh-taihu-field-control{width:100%;box-sizing:border-box}',
      '.dsh-taihu-field-control input{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12.5px}',
      // 开关包裹层保持 32px，与同级输入框等高，三列标签行才能水平对齐
      '.dsh-taihu-field-switch{display:flex;align-items:center;height:32px}',

      '.dsh-taihu-note{border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);padding:8px 10px;font-size:12.5px;line-height:18px;overflow-wrap:anywhere}',

      // 授权模式（local / remote）与 remote 专属字段
      '.dsh-taihu-mode{border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);padding:12px 14px;display:flex;flex-direction:column;gap:10px}',
      '.dsh-taihu-mode-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
      '.dsh-taihu-mode-head .dsh-taihu-field-label{flex:none}',
      '.dsh-taihu-sub{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}',
      '.dsh-taihu-sub code{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px}',

      // 「等待浏览器授权」时展示的授权链接（remote 模式）
      '.dsh-taihu-authlink{border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-module-platform);padding:10px 12px;display:flex;flex-direction:column;gap:8px}',
      '.dsh-taihu-authlink-url{margin:0;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}',
      '.dsh-taihu-authlink-actions{display:flex;align-items:center;gap:8px}',
      '.dsh-taihu-authlink-actions .dsh-taihu-message{margin:0}',
      '.dsh-taihu-note-error{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent);color:var(--dsw-alias-state-error-primary)}',
      '.dsh-taihu-message{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
      '.dsh-taihu-message-error{color:var(--dsw-alias-state-error-primary)}',
      '.dsh-taihu-toolbar{display:flex;align-items:center;justify-content:flex-end;gap:8px}',

      // 官方 Button 只提供 primary/ghost/outline/toolbar，删除这类破坏性操作在 ghost 基础上换 hover 语义色
      '.dsh-taihu-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary)}',

      '.dsh-taihu-add{border:0.5px dashed var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-bg-module-platform);padding:12px 14px;display:flex;flex-direction:column;gap:12px}',
      '.dsh-taihu-add-head{margin:0;font-size:14px;font-weight:500;line-height:22px}',
      '.dsh-taihu-add-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px}',

      '@media (max-width:680px){.dsh-taihu-fields{grid-template-columns:minmax(0,1fr)}.dsh-taihu-field-switch{height:auto}}',
    ].join('');
    var CSS_ID = '@tencent/dsh-plugin-taihu-oauth/section.css';
    if (typeof document !== 'undefined' && !document.querySelector('style[data-plugin-css="' + CSS_ID + '"]')) {
      var style = document.createElement('style');
      style.dataset.plugin = '@tencent/dsh-plugin-taihu-oauth';
      style.dataset.pluginCss = CSS_ID;
      style.textContent = css;
      document.head.appendChild(style);
    }

    // 状态点与状态标签共用同一套语义：先判错误、再判进行中，避免「连接中」被错误态盖住。
    function dotOfState(connected, needsReauth, busy, error) {
      if (error) return 'error';
      if (busy) return 'ongoing';
      if (connected) return 'done';
      return 'warning';
    }
    function statusTag(connected, needsReauth, busy, error) {
      if (error) return { tone: 'danger', label: '出错' };
      if (busy) return { tone: 'info', label: '连接中…' };
      if (connected) return { tone: 'success', label: '已连接' };
      if (needsReauth) return { tone: 'warning', label: '需重新授权' };
      return { tone: 'outline', label: '未连接' };
    }
    function isValidServerName(n) { return SERVER_NAME_PATTERN.test(n); }
    function isValidUrl(u) { return /^https?:\/\/.+/.test(u); }

    // remote 模式的公网入口地址：https（回环地址允许 http）、不能带子路径
    // （宿主按 origin + CALLBACK_PATH 拼回调地址，子路径部署不支持）。
    function isValidBaseUrl(u) {
      if (!/^https?:\/\/\S+$/.test(u)) return false;
      try {
        var parsed = new URL(u);
        if (parsed.protocol !== 'https:' && !/^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])$/.test(parsed.hostname)) return false;
        return parsed.pathname === '/' || parsed.pathname === '';
      } catch (e) { return false; }
    }
    function callbackUrlPreview(base) {
      var trimmed = String(base || '').trim().replace(/\/+$/, '');
      return trimmed === '' ? '' : trimmed + CALLBACK_PATH;
    }
    // remote 模式下宿主返回的 message 会把授权链接也拼进去；卡片里有专门的链接块，
    // 这里只留第一行，避免同一条链接显示两遍。
    function firstLine(text) { return String(text || '').split('\n')[0]; }
    // 复制授权链接：宿主 primitives 的 writeClipboard 优先，老宿主退回 execCommand
    function copyText(text) {
      if (primitives && typeof primitives.writeClipboard === 'function') {
        return Promise.resolve(primitives.writeClipboard(text)).catch(function () { return false; });
      }
      try {
        var area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', 'true');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(area);
        return Promise.resolve(!!ok);
      } catch (e) { return Promise.resolve(false); }
    }

    // 卡片与「添加服务器」表单共用同一套字段控件，避免两处几何/主题各自漂移。
    function UrlField(props) {
      return jsxRuntime.jsxs('label', {
        className: 'dsh-taihu-field',
        children: [
          jsxRuntime.jsx('span', { className: 'dsh-taihu-field-label', children: props.label }),
          jsxRuntime.jsx(primitives.Input, {
            className: 'dsh-taihu-field-control',
            type: 'text',
            value: props.value,
            disabled: props.disabled,
            placeholder: props.placeholder,
            title: props.value || void 0,
            spellCheck: false,
            autoComplete: 'off',
            onChange: function (e) { props.onChange(e.target.value); },
            onBlur: props.onBlur,
          }),
        ],
      });
    }

    function NameField(props) {
      return jsxRuntime.jsxs('label', {
        className: 'dsh-taihu-field',
        children: [
          jsxRuntime.jsx('span', { className: 'dsh-taihu-field-label', children: props.label }),
          jsxRuntime.jsx(primitives.Input, {
            className: 'dsh-taihu-field-control',
            type: 'text',
            value: props.value,
            disabled: props.disabled,
            placeholder: props.placeholder,
            spellCheck: false,
            autoComplete: 'off',
            onChange: function (e) { props.onChange(e.target.value); },
            onBlur: props.onBlur,
          }),
        ],
      });
    }

    function EnabledField(props) {
      // 用 div 而非 label：Switch 渲染成 button，label 包裹 button 得不到点击转发语义
      return jsxRuntime.jsxs('div', {
        className: 'dsh-taihu-field',
        children: [
          jsxRuntime.jsx('span', { className: 'dsh-taihu-field-label', children: props.label }),
          jsxRuntime.jsx('span', {
            className: 'dsh-taihu-field-switch',
            children: jsxRuntime.jsx(primitives.Switch, {
              checked: props.checked,
              disabled: props.disabled,
              label: props.label,
              title: props.label,
              onChange: props.onChange,
            }),
          }),
        ],
      });
    }

    /** remote 专属字段：公网入口地址（失焦提交，与服务器卡片同语义）。 */
    function BaseUrlField(props) {
      var draft = react.useState(props.value || '');
      var value = draft[0]; var setValue = draft[1];
      react.useEffect(function () { setValue(props.value || ''); }, [props.value]);
      var ok = value === '' || isValidBaseUrl(value);
      var dirty = (value || '') !== (props.value || '');

      function commit() {
        if (!ok || !dirty) return;
        props.onCommit(value.trim().replace(/\/+$/, ''));
      }

      return jsxRuntime.jsxs('div', {
        className: 'dsh-taihu-field',
        children: [
          jsxRuntime.jsx('span', { className: 'dsh-taihu-field-label', children: props.label }),
          jsxRuntime.jsx(primitives.Input, {
            className: 'dsh-taihu-field-control',
            type: 'text',
            value: value,
            disabled: props.disabled,
            placeholder: 'https://dsh.example.com',
            spellCheck: false,
            autoComplete: 'off',
            onChange: function (e) { setValue(e.target.value); },
            onBlur: commit,
          }),
          (!ok)
            ? jsxRuntime.jsx('span', { className: 'dsh-taihu-message dsh-taihu-message-error', children: props.invalidText })
            : (dirty ? jsxRuntime.jsx('span', { className: 'dsh-taihu-message', children: props.hintText }) : null),
        ],
      });
    }

    /**
     * 手动令牌（PAT）输入。密码型输入框，失焦提交：只有真正改过才写回配置，
     * 避免每次渲染都把整串令牌重写一遍配置（会触发 host 侧无谓的重挂载）。
     */
    function TokenField(props) {
      var draft = react.useState(props.value || '');
      var value = draft[0]; var setValue = draft[1];
      react.useEffect(function () { setValue(props.value || ''); }, [props.value]);
      var dirty = (value || '') !== (props.value || '');

      return jsxRuntime.jsxs('div', {
        className: 'dsh-taihu-field',
        children: [
          jsxRuntime.jsx('span', { className: 'dsh-taihu-field-label', children: props.label }),
          jsxRuntime.jsx(primitives.Input, {
            className: 'dsh-taihu-field-control',
            type: 'password',
            value: value,
            disabled: props.disabled,
            placeholder: props.placeholder,
            spellCheck: false,
            autoComplete: 'off',
            onChange: function (e) { setValue(e.target.value); },
            onBlur: function () { if (dirty) props.onCommit(String(value || '').trim()); },
          }),
          dirty
            ? jsxRuntime.jsx('span', { className: 'dsh-taihu-message', children: props.hintText })
            : null,
        ],
      });
    }

    /** 全局默认令牌：所有「手动令牌」服务器共用，省得每台重复粘贴。 */
    function DefaultTokenBlock(props) {
      var t = props.t;
      var patServers = (props.servers || []).filter(function (s) { return s.authMode === 'pat'; });
      return jsxRuntime.jsxs('div', {
        className: 'dsh-taihu-mode',
        children: [
          jsxRuntime.jsxs('div', {
            className: 'dsh-taihu-mode-head',
            children: [
              jsxRuntime.jsx('span', { className: 'dsh-taihu-field-label', children: t('defaultTokenLabel') }),
            ],
          }),
          jsxRuntime.jsx(TokenField, {
            label: t('tokenLabel'),
            value: props.value || '',
            disabled: !props.writable,
            placeholder: 'tai_pat_...',
            hintText: t('clickOutsideToSave'),
            onCommit: function (next) { props.setPatToken(next); },
          }),
          jsxRuntime.jsx('p', { className: 'dsh-taihu-sub', children: t('defaultTokenHint') }),
          patServers.length === 0
            ? jsxRuntime.jsx('p', { className: 'dsh-taihu-sub', children: t('noPatServerHint') })
            : null,
        ],
      });
    }

    /** 授权模式选择（local / remote）+ remote 公网回调预览。 */
    function AuthModeBlock(props) {
      var t = props.t;
      var mode = props.mode === 'remote' ? 'remote' : 'local';
      var writable = props.writable;
      var baseUrl = props.publicBaseUrl || '';
      var preview = callbackUrlPreview(baseUrl);

      return jsxRuntime.jsxs('div', {
        className: 'dsh-taihu-mode',
        children: [
          jsxRuntime.jsxs('div', {
            className: 'dsh-taihu-mode-head',
            children: [
              jsxRuntime.jsx('span', { className: 'dsh-taihu-field-label', children: t('modeLabel') }),
              jsxRuntime.jsx(primitives.SegmentedControl, {
                id: 'taihu-oauth-mode',
                value: mode,
                label: t('modeLabel'),
                disabled: !writable,
                options: [
                  { value: 'local', label: t('modeLocal'), title: t('modeLocalHint') },
                  { value: 'remote', label: t('modeRemote'), title: t('modeRemoteHint') },
                ],
                onChange: function (next) { props.setMode(next); },
              }),
            ],
          }),
          jsxRuntime.jsx('p', {
            className: 'dsh-taihu-sub',
            children: mode === 'remote' ? t('modeRemoteHint') : t('modeLocalHint'),
          }),
          mode === 'remote'
            ? jsxRuntime.jsx(BaseUrlField, {
                label: t('publicBaseUrlLabel'),
                value: baseUrl,
                disabled: !writable,
                invalidText: t('invalidBaseUrl'),
                hintText: t('clickOutsideToSave'),
                onCommit: function (next) { props.setPublicBaseUrl(next); },
              })
            : null,
          mode === 'remote'
            ? jsxRuntime.jsx('p', {
                className: 'dsh-taihu-sub',
                children: t('redirectUriPreview') + '：' + (preview || '—'),
              })
            : null,
          mode === 'remote' && baseUrl === ''
            ? jsxRuntime.jsx('p', {
                className: 'dsh-taihu-message dsh-taihu-message-error',
                children: t('remoteBaseUrlRequired'),
              })
            : null,
          mode === 'remote'
            ? jsxRuntime.jsx('p', { className: 'dsh-taihu-sub', children: t('remoteSecurityHint') })
            : null,
        ],
      });
    }

    function ServerCard(props) {
      var server = props.server;
      var t = props.t;
      var connect = props.connect;
      var disconnect = props.disconnect;
      var update = props.update;
      var remove = props.remove;
      var writable = props.writable;
      var busy = !!server.busy;

      var urlDraft = react.useState(server.url);
      var urlValue = urlDraft[0]; var setUrlValue = urlDraft[1];
      var nameDraft = react.useState(server.serverName);
      var nameValue = nameDraft[0]; var setNameValue = nameDraft[1];
      var copiedDraft = react.useState(false);
      var copied = copiedDraft[0]; var setCopied = copiedDraft[1];
      react.useEffect(function () { setUrlValue(server.url); }, [server.url]);
      react.useEffect(function () { setNameValue(server.serverName); }, [server.serverName]);
      react.useEffect(function () { setCopied(false); }, [server.authorizeUrl]);

      var urlOk = isValidUrl(urlValue);
      var nameOk = isValidServerName(nameValue);
      var dirty = urlValue !== server.url || nameValue !== server.serverName;
      var locked = busy || !writable;
      var tag = statusTag(server.connected, server.needsReauth, busy, server.error);
      var isPat = server.authMode === 'pat';

      function commit() {
        if (!urlOk || !nameOk || !dirty) return;
        if (nameValue !== server.serverName) {
          if (!window.confirm('修改 serverName 会让宿主创建独立的 token，旧 token 仍保留。确定吗？')) return;
        }
        update(server.id, { url: urlValue, serverName: nameValue });
      }

      // 进行中与失败共用一块 note，仅切换语义色；已连接时的错误单独走下面一行。
      var showProgress = !!(server.phase && server.phase !== 'idle' && !server.connected);
      var progressText = server.error || firstLine(server.message) || PHASE_LABELS[server.phase] || server.phaseLabel;
      var inlineError = server.error && (server.connected || server.needsReauth) ? server.error : null;

      return jsxRuntime.jsxs('div', {
        className: 'dsh-taihu-server',
        'data-id': server.id,
        children: [
          jsxRuntime.jsxs('div', {
            className: 'dsh-taihu-server-head',
            children: [
              jsxRuntime.jsxs('div', {
                className: 'dsh-taihu-server-identity',
                children: [
                  jsxRuntime.jsx(primitives.StateDot, { state: dotOfState(server.connected, server.needsReauth, busy, server.error), size: 12 }),
                  jsxRuntime.jsx('span', {
                    className: 'dsh-taihu-server-name',
                    children: server.serverName || t('unconfiguredServer'),
                  }),
                  jsxRuntime.jsx(primitives.Tag, { tone: tag.tone, children: tag.label }),
                ],
              }),
              jsxRuntime.jsxs('div', {
                className: 'dsh-taihu-server-actions',
                children: [
                  jsxRuntime.jsx(primitives.Button, {
                    size: 'sm',
                    variant: 'primary',
                    disabled: busy || !writable,
                    onClick: function () { connect(server.id); },
                    children: busy ? t('connecting') : t('connect'),
                  }),
                  jsxRuntime.jsx(primitives.Button, {
                    size: 'sm',
                    variant: 'ghost',
                    className: 'dsh-taihu-danger',
                    disabled: busy || !writable,
                    onClick: function () { disconnect(server.id); },
                    children: t('disconnect'),
                  }),
                  jsxRuntime.jsx(primitives.Button, {
                    size: 'sm',
                    variant: 'ghost',
                    disabled: busy || !writable,
                    onClick: function () {
                      if (window.confirm('确定要删除服务器「' + (server.serverName || server.id) + '」吗？此操作不会撤销 token。')) remove(server.id);
                    },
                    children: t('remove'),
                  }),
                ],
              }),
            ],
          }),

          jsxRuntime.jsxs('div', {
            className: 'dsh-taihu-fields',
            children: [
              jsxRuntime.jsx(UrlField, {
                label: t('urlLabel'),
                value: urlValue,
                disabled: locked,
                placeholder: 'https://mcpgw.knot.woa.com/tapd/',
                onChange: setUrlValue,
                onBlur: commit,
              }),
              jsxRuntime.jsx(NameField, {
                label: t('serverLabel'),
                value: nameValue,
                disabled: locked,
                placeholder: 'tapd_taihu',
                onChange: setNameValue,
                onBlur: commit,
              }),
              jsxRuntime.jsx(EnabledField, {
                label: t('enabledLabel'),
                checked: server.enabled !== false,
                disabled: locked,
                onChange: function (next) { update(server.id, { enabled: next }); },
              }),
            ],
          }),

          // 认证方式：太湖授权（OAuth）/ 手动令牌（PAT）。
          // 切到 PAT 时卡片里出现令牌输入框；切回 taihu 时把已存的令牌清掉，避免残留凭据。
          jsxRuntime.jsxs('div', {
            className: 'dsh-taihu-mode',
            children: [
              jsxRuntime.jsxs('div', {
                className: 'dsh-taihu-mode-head',
                children: [
                  jsxRuntime.jsx('span', { className: 'dsh-taihu-field-label', children: t('authModeLabel') }),
                  jsxRuntime.jsx(primitives.SegmentedControl, {
                    id: 'taihu-server-auth-' + server.id,
                    value: isPat ? 'pat' : 'taihu',
                    label: t('authModeLabel'),
                    disabled: locked,
                    options: [
                      { value: 'taihu', label: t('authModeTaihu'), title: t('authModeTaihuHint') },
                      { value: 'pat', label: t('authModePat'), title: t('authModePatHint') },
                    ],
                    onChange: function (next) {
                      if (next === (isPat ? 'pat' : 'taihu')) return;
                      update(server.id, next === 'pat' ? { authMode: 'pat' } : { authMode: 'taihu', token: '' });
                    },
                  }),
                ],
              }),
              isPat
                ? jsxRuntime.jsx(TokenField, {
                    label: t('tokenLabel'),
                    value: server.token || '',
                    disabled: locked,
                    placeholder: t('tokenPlaceholder'),
                    hintText: t('clickOutsideToSave'),
                    onCommit: function (next) { update(server.id, { token: next }); },
                  })
                : jsxRuntime.jsx('p', { className: 'dsh-taihu-sub', children: t('authModeTaihuHint') }),
              isPat
                ? jsxRuntime.jsx('p', { className: 'dsh-taihu-sub', children: t('authModePatHint') })
                : null,
            ],
          }),

          dirty
            ? jsxRuntime.jsx('p', {
                className: 'dsh-taihu-message ' + (urlOk && nameOk ? '' : 'dsh-taihu-message-error'),
                children: !urlOk ? t('invalidUrl') : !nameOk ? t('invalidServerName') : t('clickOutsideToSave'),
              })
            : null,

          showProgress
            ? jsxRuntime.jsx('div', {
                className: 'dsh-taihu-note' + (server.error ? ' dsh-taihu-note-error' : ''),
                children: progressText,
              })
            : null,

          // remote 模式：宿主打不开浏览器，授权链接交到面板上（复制 / 直接打开）
          server.authorizeUrl
            ? jsxRuntime.jsxs('div', {
                className: 'dsh-taihu-authlink',
                children: [
                  jsxRuntime.jsx('span', { className: 'dsh-taihu-field-label', children: t('authorizeLinkLabel') }),
                  jsxRuntime.jsx('p', { className: 'dsh-taihu-authlink-url', title: server.authorizeUrl, children: server.authorizeUrl }),
                  jsxRuntime.jsxs('div', {
                    className: 'dsh-taihu-authlink-actions',
                    children: [
                      jsxRuntime.jsx(primitives.Button, {
                        size: 'sm',
                        variant: 'primary',
                        onClick: function () { window.open(server.authorizeUrl, '_blank', 'noopener'); },
                        children: t('openAuthorizeLink'),
                      }),
                      jsxRuntime.jsx(primitives.Button, {
                        size: 'sm',
                        variant: 'outline',
                        onClick: function () {
                          copyText(server.authorizeUrl).then(function (ok) { setCopied(ok !== false); });
                        },
                        children: copied ? t('copied') : t('copyLink'),
                      }),
                    ],
                  }),
                  jsxRuntime.jsx('p', { className: 'dsh-taihu-message', children: t('authorizeHint') }),
                ],
              })
            : null,

          server.expiresAt
            ? jsxRuntime.jsx('p', {
                className: 'dsh-taihu-message',
                children: t('tokenExpiresAt') + '：' + new Date(server.expiresAt).toLocaleString(),
              })
            : null,
          inlineError
            ? jsxRuntime.jsx('p', { className: 'dsh-taihu-message dsh-taihu-message-error', children: inlineError })
            : null,
        ],
      });
    }

    function AddServerForm(props) {
      var t = props.t;
      var add = props.add;
      var writable = props.writable;
      var urlDraft = react.useState('');
      var urlValue = urlDraft[0]; var setUrlValue = urlDraft[1];
      var nameDraft = react.useState('');
      var nameValue = nameDraft[0]; var setNameValue = nameDraft[1];
      var enabledDraft = react.useState(true);
      var enabledValue = enabledDraft[0]; var setEnabledValue = enabledDraft[1];
      var authDraft = react.useState('taihu');
      var authValue = authDraft[0]; var setAuthValue = authDraft[1];
      var tokenDraft = react.useState('');
      var tokenValue = tokenDraft[0]; var setTokenValue = tokenDraft[1];

      var urlOk = isValidUrl(urlValue);
      var nameOk = isValidServerName(nameValue);
      var canSubmit = writable && urlOk && nameOk && urlValue && nameValue;

      function submit() {
        if (!canSubmit) return;
        add(urlValue, nameValue, enabledValue, authValue, authValue === 'pat' ? tokenValue : '');
        setUrlValue(''); setNameValue(''); setEnabledValue(true);
        setAuthValue('taihu'); setTokenValue('');
      }

      return jsxRuntime.jsxs('div', {
        className: 'dsh-taihu-add',
        children: [
          jsxRuntime.jsx('h4', { className: 'dsh-taihu-add-head', children: t('addServer') }),
          jsxRuntime.jsxs('div', {
            className: 'dsh-taihu-fields',
            children: [
              jsxRuntime.jsx(UrlField, {
                label: t('urlLabel'),
                value: urlValue,
                disabled: !writable,
                placeholder: 'https://mcpgw.knot.woa.com/tapd/',
                onChange: setUrlValue,
              }),
              jsxRuntime.jsx(NameField, {
                label: t('serverLabel'),
                value: nameValue,
                disabled: !writable,
                placeholder: 'tapd_taihu',
                onChange: setNameValue,
              }),
              jsxRuntime.jsx(EnabledField, {
                label: t('enabledLabel'),
                checked: enabledValue,
                disabled: !writable,
                onChange: setEnabledValue,
              }),
            ],
          }),
          jsxRuntime.jsxs('div', {
            className: 'dsh-taihu-mode',
            children: [
              jsxRuntime.jsxs('div', {
                className: 'dsh-taihu-mode-head',
                children: [
                  jsxRuntime.jsx('span', { className: 'dsh-taihu-field-label', children: t('authModeLabel') }),
                  jsxRuntime.jsx(primitives.SegmentedControl, {
                    id: 'taihu-add-auth-mode',
                    value: authValue,
                    label: t('authModeLabel'),
                    disabled: !writable,
                    options: [
                      { value: 'taihu', label: t('authModeTaihu'), title: t('authModeTaihuHint') },
                      { value: 'pat', label: t('authModePat'), title: t('authModePatHint') },
                    ],
                    onChange: setAuthValue,
                  }),
                ],
              }),
              authValue === 'pat'
                ? jsxRuntime.jsx(TokenField, {
                    label: t('tokenLabel'),
                    value: tokenValue,
                    disabled: !writable,
                    placeholder: t('tokenPlaceholder'),
                    hintText: t('tokenAddedHint'),
                    onCommit: function (next) { setTokenValue(next); },
                  })
                : null,
              jsxRuntime.jsx('p', {
                className: 'dsh-taihu-sub',
                children: authValue === 'pat' ? t('authModePatHint') : t('authModeTaihuHint'),
              }),
            ],
          }),
          jsxRuntime.jsxs('div', {
            className: 'dsh-taihu-add-actions',
            children: [
              (urlValue && !urlOk)
                ? jsxRuntime.jsx('span', { className: 'dsh-taihu-message dsh-taihu-message-error', children: t('invalidUrl') })
                : null,
              (nameValue && !nameOk)
                ? jsxRuntime.jsx('span', { className: 'dsh-taihu-message dsh-taihu-message-error', children: t('invalidServerName') })
                : null,
              jsxRuntime.jsx(primitives.Button, {
                size: 'sm',
                variant: 'primary',
                disabled: !canSubmit,
                onClick: submit,
                children: t('addServer'),
              }),
            ],
          }),
        ],
      });
    }

    function TaihuSection(props) {
      var useTaihu = props.useTaihu;
      var connect = props.connect;
      var disconnect = props.disconnect;
      var add = props.add;
      var update = props.update;
      var remove = props.remove;
      var refresh = props.refresh;
      var setMode = props.setMode;
      var setPublicBaseUrl = props.setPublicBaseUrl;
      var setPatToken = props.setPatToken;
      var t = props.t;
      var state = useTaihu(function (s) { return s; });
      React.useEffect(function () { refresh(); }, []);

      var serverNodes = (state.servers || []).map(function (srv) {
        return jsxRuntime.jsx(ServerCard, {
          server: srv,
          t: t,
          connect: connect, disconnect: disconnect,
          update: update, remove: remove,
          writable: state.writable,
        }, srv.id);
      });

      return jsxRuntime.jsxs('div', {
        className: 'dsh-taihu-section',
        children: [
          jsxRuntime.jsx('h3', { className: 'dsh-taihu-title', children: t('settingsNav') }),

          jsxRuntime.jsx('p', { className: 'dsh-taihu-intro', children: t('intro') }),

          jsxRuntime.jsx(AuthModeBlock, {
            t: t,
            mode: state.mode,
            publicBaseUrl: state.publicBaseUrl,
            writable: state.writable,
            setMode: setMode,
            setPublicBaseUrl: setPublicBaseUrl,
          }),

          jsxRuntime.jsx(AddServerForm, {
            t: t, add: add, writable: state.writable,
          }),

          jsxRuntime.jsx(DefaultTokenBlock, {
            t: t,
            value: state.patToken,
            servers: state.servers,
            writable: state.writable,
            setPatToken: setPatToken,
          }),

          (state.servers && state.servers.length > 0)
            ? jsxRuntime.jsx('div', {
                className: 'dsh-taihu-list',
                children: serverNodes,
              })
            : jsxRuntime.jsx('div', {
                className: 'dsh-taihu-empty',
                children: t('noServers'),
              }),

          jsxRuntime.jsx('div', {
            className: 'dsh-taihu-toolbar',
            children: jsxRuntime.jsx(primitives.Button, {
              size: 'sm',
              variant: 'outline',
              disabled: !state.writable,
              onClick: function () { refresh(); },
              children: t('refreshAll'),
            }),
          }),

          state.lastError
            ? jsxRuntime.jsx('p', { className: 'dsh-taihu-message dsh-taihu-message-error', children: state.lastError })
            : null,
        ],
      });
    }

    /* ── 插件体 ───────────────────────────────────────────── */

    var inject = ['slots', 'locale', 'configForms'];
    var LOCALE_NS = 'taihu-oauth.settings';
    var dicts = {
      zh: {
        intro: '为每个太湖认证保护的 MCP streamable-http 端点独立配置、授权与维护。每台服务器独立 OAuth（独立 token）；删除前先「断开」以下线工具但保留 token。',
        urlLabel: '网关 URL',
        serverLabel: '工具命名空间',
        enabledLabel: '启用',
        addServer: '添加服务器',
        remove: '删除',
        connect: '连接',
        connecting: '连接中…',
        disconnect: '断开',
        refreshAll: '刷新全部',
        invalidUrl: 'URL 必须以 http(s):// 开头',
        invalidServerName: '命名空间只允许 [A-Za-z0-9_-]，最多 32 字符',
        clickOutsideToSave: '（修改后失焦即保存）',
        unconfiguredServer: '未配置',
        noServers: '尚未添加任何 MCP 服务器。使用上方「添加服务器」配置你的第一个连接。',
        tokenExpiresAt: 'token 到期',
        settingsNav: '太湖认证',
        modeLabel: '授权模式',
        modeLocal: '本机',
        modeRemote: '远程',
        modeLocalHint: 'dsh 与浏览器在同一台机器：连接时宿主自动打开浏览器，回调走 127.0.0.1 随机端口。',
        modeRemoteHint: '浏览器在别的设备上（公网域名 / 手机）：宿主不会打开浏览器，改为给出授权链接由你打开；回调注册到下面的公网地址。',
        publicBaseUrlLabel: '公网入口地址',
        invalidBaseUrl: '需为 https://域名（回环地址可用 http://），且不能带子路径',
        remoteBaseUrlRequired: '远程模式必须填写「公网入口地址」（每个部署的入口不同，插件不会替你猜），否则连接会直接失败',
        redirectUriPreview: '回调地址（动态注册时上报）',
        remoteSecurityHint: '提示：该回调地址必须能被浏览器直接访问（公网 https）。若 nginx 全站 Basic Auth，需为 /taihu-oauth/callback 放行，否则浏览器会先弹登录框。',
        authorizeLinkLabel: '授权链接',
        openAuthorizeLink: '打开授权页',
        copyLink: '复制链接',
        copied: '已复制',
        authorizeHint: '在能访问太湖认证的浏览器里打开该链接完成认证（手机 iOA 确认）；完成后这里会自动显示「已连接」。',
        authModeLabel: '认证方式',
        authModeTaihu: '太湖授权',
        authModePat: '手动令牌',
        authModeTaihuHint: '标准 OAuth 2.1（PKCE + 动态注册）：点「连接」后浏览器完成太湖统一认证，token 到期前自动刷新。',
        authModePatHint: '网关支持静态 Authorization 时使用：直接用手动令牌（太湖 PAT）挂载，不跑 OAuth，也不会自动刷新——令牌过期需重新粘贴。',
        tokenLabel: '令牌（PAT）',
        tokenPlaceholder: 'tai_pat_... 或 Bearer tai_pat_...',
        tokenAddedHint: '（失焦即写入，新增后自动挂载）',
        defaultTokenLabel: '默认令牌',
        defaultTokenHint: '所有「手动令牌」服务器共用；每台服务器也可以在自己的卡片里填专用令牌覆盖它。令牌申请：https://tai.it.woa.com/user/pat',
        noPatServerHint: '当前没有「手动令牌」服务器。把某台卡片的认证方式切成「手动令牌」即可使用这里的默认值。',
      },
      en: {
        intro: 'Configure each Taihu-authenticated MCP streamable-http endpoint independently. Each server runs its own OAuth flow (separate token). Disconnect first to unregister tools without revoking the token.',
        urlLabel: 'Gateway URL',
        serverLabel: 'Tool namespace',
        enabledLabel: 'Enabled',
        addServer: 'Add server',
        remove: 'Remove',
        connect: 'Connect',
        connecting: 'Connecting…',
        disconnect: 'Disconnect',
        refreshAll: 'Refresh all',
        invalidUrl: 'URL must start with http(s)://',
        invalidServerName: 'Namespace must match [A-Za-z0-9_-]{1,32}',
        clickOutsideToSave: '(blur to save)',
        unconfiguredServer: 'unconfigured',
        noServers: 'No MCP servers yet. Use 「Add server」above to set up your first connection.',
        tokenExpiresAt: 'Token expires',
        settingsNav: 'Taihu Auth',
        modeLabel: 'Authorization mode',
        modeLocal: 'Local',
        modeRemote: 'Remote',
        modeLocalHint: 'dsh and the browser run on the same machine: the host opens the browser and receives the callback on a random 127.0.0.1 port.',
        modeRemoteHint: 'The browser is on another device (public domain / phone): the host will not open a browser and hands you an authorization link instead; the callback is registered at the public address below.',
        publicBaseUrlLabel: 'Public base URL',
        invalidBaseUrl: 'Must be https://host (http:// allowed for loopback) without a sub-path',
        remoteBaseUrlRequired: 'Remote mode requires a public base URL (every deployment differs, so the plugin will not guess one) — otherwise connecting fails immediately',
        redirectUriPreview: 'Redirect URI (sent to DCR)',
        remoteSecurityHint: 'Note: this callback URL must be reachable by the browser (public https). With site-wide nginx Basic Auth, exempt /taihu-oauth/callback or the browser will show a login prompt first.',
        authorizeLinkLabel: 'Authorization link',
        openAuthorizeLink: 'Open authorization page',
        copyLink: 'Copy link',
        copied: 'Copied',
        authorizeHint: 'Open this link in any browser that can reach the Taihu auth server (confirm on mobile iOA); this card switches to Connected automatically once done.',
        authModeLabel: 'Authentication',
        authModeTaihu: 'Taihu OAuth',
        authModePat: 'Manual token',
        authModeTaihuHint: 'Standard OAuth 2.1 (PKCE + dynamic registration): Connect opens the browser for Taihu SSO and the token refreshes automatically.',
        authModePatHint: 'For gateways that accept a static Authorization header: mounts with the manual token (Taihu PAT) and skips OAuth entirely — no refresh, so re-paste the token when it expires.',
        tokenLabel: 'Token (PAT)',
        tokenPlaceholder: 'tai_pat_... or Bearer tai_pat_...',
        tokenAddedHint: '(saved on blur, mounted right after adding)',
        defaultTokenLabel: 'Default token',
        defaultTokenHint: 'Shared by every manual-token server; a server card can override it with its own token. Issue tokens at https://tai.it.woa.com/user/pat',
        noPatServerHint: 'No manual-token servers yet. Switch a card to 「Manual token」to use this default.',
      },
    };

    function apply(ctx) {
      var t = ctx.locale.bind(LOCALE_NS);
      ctx.effect(function () { return ctx.locale.register(LOCALE_NS, dicts); }, 'taihu-oauth: settings dictionaries');

      // dsh ≥0.1.7：settings 表单服务由 configForms 提供，以 profile 条目 id 为 key
      // （本插件的条目 id 即 NS），快照字段与旧 settingsScope 一致。
      var scope = ctx.configForms.get(NS);
      var controller = createTaihuController(scope);
      ctx.effect(function () {
        controller.start();
        return function () { controller.dispose(); };
      }, 'taihu-oauth: settings page lifecycle');

      var injected = function () {
        return {
          hooks: { taihu: controller },
          ...controller.actions,
        };
      };

      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register({
          name: 'settings.section',
          id: 'taihu-oauth',
          order: 80,
          label: function () { return t('settingsNav'); },
          locale: LOCALE_NS,
          inject: injected,
        }, TaihuSection);
      });
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
