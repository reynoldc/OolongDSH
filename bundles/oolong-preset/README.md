# @local/dsh-oolong-preset

Oolong 的两个 agent 预设模式，合并为一个包：

| 预设 id | 显示名 | 用途 | 来源 |
|---|---|---|---|
| `lite-dev` | 精简开发 | 通用开发，核心工具，按风险规划与验证 | 原 `@local/dsh-lite-dev-preset` |
| `ue` | UE 开发 | Unreal Engine 开发，索引搜索、资产导出、阻塞等待子代理 | 原 `@local/dsh-ue-preset` |

**历史会话不受影响。** 会话日志记录的是预设 **id**（`agent-preset/selected`），不是包名；本包保持 `ue`、`lite-dev` 两个 id 与 `preset-ue`、`preset-lite-dev`、`lite-dev-diagnostics` 三个行 id 不变，所以合并前创建的会话仍按原 id 解析到各自的预设。**同一个 id 只能被注册一次**（`Duplicate agent preset`），因此旧包 `@local/dsh-ue-preset`、`@local/dsh-lite-dev-preset` 必须在安装本包的同时卸载，不能并存。

`ue` 预设的 patch 引用 `@local/dsh-search-index`（`tool-fs-search` 行）与 `@local/dsh-ue-tools`（`wait-agents`、`export-asset` 行），这两个包需同时安装。缺失时 `ue` 被标为 `broken`，**客户端选择器会直接把 broken 的预设过滤掉**（不是灰显），表现为「UE 模式不见了」。

`ue` 的 delegation 组**不再**包含 `…/dsh-tool-subagent-control/list-agents`：DSH 0.2.2-rc.5 起该入口已并入包根（`list_agents` 由 `lib/index.js` 注册），子路径不复存在，保留它会令整个预设 broken。

## `ue` 预设与 `standard` 的差异

| 变化 | 行 | 依据 |
|---|---|---|
| 移除 | `tool-workflow`、`workflow-ptc` | 0 次使用，3,405 B schema |
| 移除 | `tool-schedule` | 0 次使用，5,978 B |
| 移除 | `tool-subagent-fork` | 0 次使用，1,272 B |
| 替换 | `tool-fs-search` → `@local/dsh-search-index` | 同工具名，索引加速 |
| 新增 | `@local/dsh-ue-tools/wait-agents` | 单个会话里 5,025 s 的 `Start-Sleep` |
| 新增 | `@local/dsh-ue-tools/export-asset` | 17 次 shell 驱动的 t3d 导出 |
| 保留 | `planning` | 空闲时仅 474 B，仅 plan mode 注入 |

`tool-fs-search` 行 id 刻意不变，profile patch 仍可单独覆盖该行。persona 点名 `ue_export_asset`，因为工具已存在，点名才会让模型去用它。

## 兼容性

`engines.dsh` 为 `>=0.2.2-rc.5 <0.3.0-0`（宿主按 `semver.satisfies(…, {includePrerelease:true})` 判定）。旧写法是精确版本 `0.2.1-rc.5`，DSH 一升级就被拒载。区间会随 0.2.x 的后续版本放行，到 0.3 再重新核验。

---

# 精简开发（`lite-dev`）

DSH 独立通用开发预设，标识 `lite-dev`。安装后新建会话，在模式/预设选择器选择「精简开发」。已有会话保留原预设及其修订，不会被自动切换。它没有 Folio 专用工具、命令、项目路径或强制项目技能。

## 工具与行为

- 保留读写、图片读取、官方 glob/grep、平台 Shell、工作目录和后台作业管理。
- 保留按需网页查询、提问、待办、规划审批、普通子代理与其生命周期控制。
- 保留技能加载、GenUI 渲染/验证、文件交付与侧栏打开；日常回复不强制 GenUI。
- 不挂载 workflow、持久目标及提醒。不在此预设暴露 UE、办公协作、设计生成、DSH 插件管理等全局扩展工具。需要这些能力时选择标准或对应专用模式。
- 沿用项目约定和现有脚本，最小改动，风险驱动验证；不自动堆设计/实施/结果文档。公开接口、架构、配置及运行方式变化仍更新相关现有文档。高风险边界、权限和用户数据保护不降低。

`cordis.patch.yml` 只插入新声明；不覆盖标准模式、不关闭全局插件、不修改用户项目配置。`index-v1.js` 在预设作用域注册提示段及全局工具 deny mask，普通子代理继承该作用域。显式拒绝全局非核心工具名称，避免 allow mask 在后代作用域误删预设自身的核心工具。注册变化时刷新 mask；不使用 shell 命令拦截。工具目录精简不是安全沙箱。

## 安装与验证

通过 `bootstrap.ps1` 安装（已列入 `scripts/bundles.json`，与另外三个包一起打成 tgz）。运行时要求见上文「兼容性」。

[diagnostics-v2.js](<diagnostics-v2.js>) 是只读 Host Inspect provider，不新增模型执行工具。**1.0.3 初始化只注册诊断入口，首次执行 `inspect` 才解析 Host scope 模块、读取声明、采样标准/精简预设和合成后代作用域，随后释放 lease。** 不创建真实会话、不发模型请求、不写项目数据。通过 Cordis Inspect 先发现 `LiteDevDiagnostics`，再查询其 `inspect` 方法。

修复原因：`acquireScope` 的预设诊断在遇到待激活服务时会等待 Host Loader 完成；在诊断插件自身初始化里等待它，会把自己纳入等待环。初始化时连 `readDocument('standard')` 也不能保证成功：标准预设可能尚未注册。注册顺序注释不能替代就绪条件，因此所有诊断读取均按需延后，初始化不启动后台采样任务。

`baseline.declaration` 与 `baseline.runtime` 均为 `first-successful-inspect`，`preInstallRuntimeCaptured` 为 `false`。`standardUnchanged` 只表示相对**首次完整成功诊断**的声明/schema/GenUI 段是否漂移；第一次相等是建立基线，不能证明安装前后标准预设未变。失败或取消不建立基线，下次可重试。基线保留不可变字符串，不持有 scope lease。

本机曾通过用户 patch 禁用 `lite-dev-diagnostics` 恢复启动。此修复**不自动移除该禁用项、不修改正式 profile、不重启 Desktop**。该禁用项按**行 id** 生效，所以改包名后仍然有效；要重新启用诊断，需手动删除 profile `cordis.patch.yml` 里的 `lite-dev-diagnostics` 禁用行。

普通 `subagent` 沿用标准的 `modelSelectionSettings` 配置，随真实 Agent 加入作用域后注册；冷态预设查询看不到它属于正常行为。子代理模型选择与发现取决于用户的会话设置。已验证该组件挂载及源代码契约，尚未创建真实 Agent 或执行模型请求来测试委派。

包内回归命令：`node --test tests/policy.test.mjs tests/diagnostics.test.mjs`。既有策略测试覆盖限定全局工具、核心工具继承、后安装扩展、GenUI 回调/原始 schema 和卸载清理；[诊断测试](<tests/diagnostics.test.mjs>) 直接执行诊断模块，用“apply 返回后才放行”的 ready gate 防止循环等待复发，覆盖基线漂移、失败重试、取消及 lease 释放。

仓库根目录运行 `node --test bundles/oolong-preset/tests/*.test.mjs tests/oolong-preset-startup.test.mjs`。另有[真实启动回归](<../../tests/oolong-preset-startup.test.mjs>)，使用 Desktop 自带 Electron、app.asar 中真实 Loader/Inspect 注册器/预设/scope、私有 fixture profile，保持诊断启用；无网络监听、无真实会话或模型请求，不读取或修改实际 profile。该 fixture 没有安装 GenUI，真实 GenUI 回调由包内 mock 契约覆盖。

静态提示词与 schema 的字符估计仅供比较，**不是首轮请求实际 token、tokenizer 或速度测量**；真实会话的项目约定、技能目录、动态上下文及适配器开销未计入。未做真实业务项目回归，未实测浏览器选择器和图标绘制。

图标为本 bundle 原创 SVG，无第三方素材。中英文显示资源均随包导出。
