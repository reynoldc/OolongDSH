# standard 接入与索引设置页（0.2.0）

> 2026-10-27。本轮目标：standard/UE 共享索引，提供完整设置 UI，不替换官方安装体、不重写整个 standard preset、不修改项目文件。

## standard 接入

实际 runtime 的 standard preset 位于 `dsh-web-app/presets/standard.patch.yml`，不是 dsh-base。普通 patch 不递归进入 preset 的 `config.plugins`，也不深合并 config；因此写一条“子 row patch”不是正确办法，复制整份官方配置也会丢失版本兼容性。

本实现增加 Host `oolongPresetTransform` gate，在当前已验证的 Cordis/Loader 的首次 `internal/config` 边界，仅替换 standard 的 `tool-fs-search`。其余 plugin rows、groups、disabled、表达式和配置保留原样；不调用预设 register 覆写、不更新已加载的 revision。

- bundle 只给 `preset-standard` 加顶层 inject gate，不写整个 config。
- 目标搜索插件已为 local 时幂等；自定义插件、未知官方字段和版本/契约差异保留原配置并报告未接入。
- 安装预检检查实际 status.applied、standard 和 UE 的工具可见性。
- standard 继续保留 workflow、fork、schedule 等原有声明，UE 的精简配置不扩散到 standard。
- 两个 scope 的 `searchIndex.states` 来自同一 Host 服务。

该适配针对 DSH 0.2.1-rc.3（Cordis 4.0.5、Loader 1.0.6），使用了精确检查的内部配置边界；未来版本需重新验收。用户后置 patch 若覆盖 inject gate 或自定义目标工具，预检会停，不自动删除用户配置。

## 设置入口与功能

独立入口：**设置 → 搜索索引 / Settings → Search index**。

使用实际 `settings.section` 顶层 slot，不把页面塞进聊天工具，也不是只生成一个 JSON 表单。

包含：

- 已知工作区下拉列表；可输入任意工作区绝对目录。
- 额外根目录（每行一个，最多 32 个）。
- 排除目录名称（不是路径/glob，最多 64 个）。
- TTL（1 秒–24 小时，毫秒精度）。
- 显式保存配置、刷新状态、重建索引、确认清除、取消构建。
- 配置根、实际已索引根、缺失根、文件数、大小、绝对构建时间及构建耗时。
- standard 实际接入状态、UE 索引接入状态。
- 中英双语、输入校验、忙碌状态、错误提示、未保存草稿保护、切工作区确认、过期响应隔离和 effect 清理。

默认工作区是 Host 的启动工作目录，**不假装它就是当前聊天工作区**。例如可从下拉列表选 ProjectH，再看它的引擎根和已有索引。

保存仅修改选中工作区的机器设置，不自动执行构建或修改项目。保存后下一次 indexed query 会检测失效/配置差异，或点击重建立即更新。

## 持久化与权限

设置文件：`$DSH_HOME/storages/search-index/settings.json`，版本 1，按工作区键隔离，原子替换。

- 保存传回 expectedRevision；两个窗口同时编辑时旧 revision 被拒绝，不默默覆盖。
- profile 配置提供默认值；存在 UI 保存项时该工作区使用保存的 policy。
- 更改额外根/排除/TTL 对后续查询生效，无需重启索引 service。
- 清除只清 cache，不删除项目文件或保存 policy。
- Host API 严格校验参数，并仅允许 deployment owner。通过已有 Typert Gateway/Connection，不额外开放 HTTP API 或端口。

## 两个必须经过真实契约验证的点

1. **客户端 namespace 挂载**：`ctx.typert.remotes.register` 只注册描述符，不创建 `remote.searchIndexSettings`。必须 `await ctx.remote.$mount(...)` 后再注入 namespace；否则页面一直 pending。
2. **strict 输入 codec**：实际 ClientRemoteService 强制参数使用 strict codec，不能用 src-json 冒充生成客户端接口。本页使用真实 Zod strictObject/typeSymbol/create；Host 同时做严格请求和业务范围校验。

这两个问题不能由预置 fake namespace 的单元测试发现，因此增加了真实 ClientRemoteService → Gateway → Settings Service 测试。

另外，Host client-module 扫描不把包的 subpath 当作独立 client package。为发布浏览器资源加入一个 bare-package Host row，关闭它的全部工具开关；实际 glob/grep/search_index 仍只在预设 scope 注册。

## 已执行验证

- combined 安全 Node 回归 **66/66** 通过，无 skip。包括既有索引匹配/生命周期、15 项 standard transform、14 项 UI controller/契约、policy 持久化以及实际 runtime fixtures。
- 真正的 Cordis/Loader/agentPresets：standard 与 UE 无 broken；两个 scope 使用同一 Host index state，standard workflow/fork 保留。schedule 声明保留；隔离诊断因不启动 Web session controller，不把 schedule 工具数当作完整正式 catalog。
- 真正的 ClientRemoteService 和 TypertGateway：UI controller 可通过 namespace read/save；严格 codec、owner 限制、并发 revision、重建/清除、保存重载和工作区隔离通过。
- 真正的 ClientModuleRegistry：浏览器包进入实际 graph，版本化 combo 能返回 200，内容包含设置页和 API。不是只检查文件存在。
- 所有行为测试使用临时 home/workspace，不写真实项目或真实 index cache。

## 安装结果

已安装 **search-index 0.2.0**；UE tools/preset 保持 0.1.1。源快照预检、安装副本的 actual Loader/standard/UE/Settings API/client graph 检查全部通过。又用实际安装的客户端和 Host 模块重复 ClientRemoteService → Gateway → policy 保存测试，通过。

用户 profile `cordis.patch.yml` 和 `cordis.yml` 与安装前备份 SHA256 相同，ProjectH 的引擎根未改写。备份目录：`~/.dsh/profiles/desktop/oolong-backups/20261027-203928-dd5414fdef6743659f9e17b42691b9f0/`。

## 构建与刷新

`node scripts/build-search-client.mjs` 构建这个包的 native client artifact。bootstrap 会先构建、做真实源快照预检，再打三个 tgz、安装，最后检查安装副本。

没有启动另一个 Web server，也没有改官方 Web shell。没有宣称 HMR 自动生效：现有 Desktop 必须加载新的模块版本（通常完整退出后重启）。

**0.2.1 的实际 Desktop 设置页可见性已由用户确认。** 自动化测试覆盖挂载、传输、保存/重建/清除与状态逻辑；用户实机确认页面不再空白。未把此确认扩展为“用户已逐个手工验证所有按钮”。

## 0.2.1：实际页面空白修复

用户实际打开 0.2.0 的“搜索索引”入口后，页面空白。Console 精确报错：

```text
TypeError: Illegal invocation
  at SearchIndexController.activate
slot entry crashed in 'settings.section'
```

根因不是 API 缺失、controller 参数缺失或 duplicate t。`activate()` 把浏览器原生 `setInterval` 保存成控制器字段，随后通过 `this.setTimer(...)` 调用；浏览器 Web-IDL 要求 receiver 是 Window，这个调用却把 controller 作为 this。清理中的 `clearInterval` 也有同一问题。Node 的 timers 接受该调用方式，所以之前 fixture 没抓到；React slot error boundary 捕获 effect 崩溃后只留下空错误 anchor。

修复：默认定时器改为箭头适配器，通过 `globalThis.setInterval(...)` / `globalThis.clearInterval(...)` 以正确 receiver 调用。新增独立 page realm 的 brand-checked timers 回归，执行 activate、异步状态接受及 cleanup，旧调用会抛 Illegal invocation，修复后通过。客户端测试 **15/15** 通过。

已安装修复后的 **0.2.1**。源/安装副本真实 Loader、standard/UE、Settings API 和 client graph 检查通过；部署任务退出 0。备份位于 `~/.dsh/profiles/desktop/oolong-backups/20261027-232913-034116fb9162479d98e0cc10a30d0d15/`。

这轮没有启动新服务器或声称自动 HMR。用户完整重启 Desktop 后，在 2026-10-27 23:48（Asia/Shanghai）确认：“好了，设置页面已经能看到了”。因此本阶段的 standard 共享索引接入＋索引设置页实现、安装、自动回归和实机可见性验证完成。

仍保留原有边界：无文件 watcher 的外部变更受 TTL 限制；standard 的内部配置适配在 DSH 升级后需重新验收；UE 资产导出与 wait_agents 的深入行为验证不属于本阶段完成范围。
