# 工作区 MCP 阶段 A：实际接口与隔离核验

## 1. 范围与当前结论

对应 [开发方案](11-工作区MCP路由与工程隔离开发方案.md)。用户批准本批只新增本文件、`tests/run-workspace-mcp-probe.mjs`、`tests/workspace-mcp-runtime.test.mjs` 和 `tests/fixtures/workspace-mcp/fake-server.mjs`。这是实际 Desktop 运行时中的可执行原型，不是已安装插件。

不改生产 bundle、安装清单、活动 profile、`.agent` 文档、UE 工程；不启动 Web 服务或监听网络端口；不调用真实 MCP/Editor、不执行 UE 构建。不混入已有未提交改动。

阶段 A 必须区分：源码可见候选接口、实际运行通过、未验证的生产集成。仅按 `exec.agent` 路由不足以证明隔离，模型可见 schemas、resources、templates、cursors、instructions 和 lifecycle 同样需要证据。

阶段 A 已通过实际 Desktop fixture 核验：真实 Agent 的公开 scoped API 和 MCP adapter 可以承载隔离原型，不需要先修改官方安装体。但这只证明当前构建的接口可行性，不等于生产插件或 live PHEditorPortal 已通过隔离验收。切换 preset 不会自动撤销 Agent overlay，生产路由必须补显式双重所有权与回收。详见第 6 节。

## 2. 已核实的 Desktop 基线

安装包：`C:\Users\reynoldchen\AppData\Local\Programs\DeepSeek Harness\resources\app.asar`；内部 DSH 的 `node_modules/@deepseek-ai` 为下文源码基准。实际 Electron RUN_AS_NODE 可读取 ASAR 与导入依赖，无须复制或修改安装包。

- Desktop `0.2.1-rc.5`，构建 commit `d4db512a969fccf0c5cc7ec8fe38e9c1d27af916`，dirty=false。
- Electron `44.7.0`，Node `24.21.0`，MCP client SDK `2.2.0`。
- 已实际导入 `@deepseek-ai/dsh-mcp-client`，`createMcpToolDefinition` 为函数。包内若干声明文件并不存在，不能宣称 TypeScript 签名已核验。
- ASAR 虚拟路径不适用于本环境的 glob/grep；已知文件使用 read，必要的精确定位由 Electron fs 读取实现。

已采集安装源码 SHA256：

| 模块 | SHA256 |
| --- | --- |
| dsh-mcp-client | 64dfc9127a47d9d453d72022b47d3b8d8a5c82cad756ac1114b09faf1a956120 |
| dsh-working-directory | af5bb7f33c52efe018da19c39c54e07b5a3ac804fff83f8a68e341f411ecf703 |
| dsh-workspace | 931ca0cb10c5102066c7723690a887f0e6e8e7ab0ffdee1a782686745b0b934f |
| dsh-tools | 1e53932e7c4213ea24a7d87f06960b7a7702cb21f8a5741c97242b4a470a442a |
| dsh-mcp-resources | 7fa2e6049494b502ae756bf557c1f744a07835b850e6e0e0ddb555a488f3a094 |
| dsh-system-prompt | 7be9f7aafbf345d01ddcc12fd297b16e9a1d41283a6a04073b867becca0bf020 |
| dsh-agent-preset-registry | 95edcc66175a87091ba90fe0809246821df470bf960e1cfd725b5ca6baaf4f07 |
| dsh-agent | 7b59cf82c2784c25bdce4e3e24e5e5303b02b9f1003efacf50255492d17baf8b |

## 3. 实际公开边界：预编码证据

位置均为上述安装包 `dsh/node_modules/@deepseek-ai/<模块>/lib/index.js`，行号针对当前构建。

| 需求 | 已读源码位置 | 实际语义与约束 |
| --- | --- | --- |
| MCP adapter 复用 | dsh-mcp-client:179–254、836 | 导出未注册 definition；`options.call(argsObj, exec)` 可由路由层持有 transport。默认同步工具闭包绑定固定 connection，不应复用为多工程 dispatcher。 |
| 调用者与 prompt scope | dsh-agent:291–296；dsh-tools:2802、2932–2942、3055–3074、3233–3236 | `assembleContextFor(agent)` 带 agent/scope；工具 schema 与执行按 scope/exec.agent 查找。 |
| 注册层与撤销 | dsh-scope:151–217、296–334；dsh-tools:2969–3002 | Agent overlay 可以 shadow 同名祖先工具；返回精确 effect disposer。restrict 只遮祖先层，不能替代注册治理。 |
| scoped service 注入与启动 | cordis:123–142、763–765、883–894、1393–1402 | 原始 createScope ctx 不能直接读取未声明 inject 的 `.tools`。本原型在 scope 下用 `ctx.plugin({ inject, apply(inner) }, {})` 注册；`await fiber.await()` 后检查 `state === 2`，不能只 await plugin 返回值。`ctx.get(name)` 同样保留 scope/tracker，但不建立依赖更新自动生命周期。 |
| 真 Agent 与 owner | dsh-agent:445–470；dsh-agent-loop:771–789、1681–1803、1893–1955 | factory `create({sessionId, meta, setup, parentAgent})` 实例化 ReactLoopAgent；其 scope key 就是 Agent。setup 在发布前、回滚覆盖内执行。不是自行拼 Agent 对象。 |
| 共享 preset generation | dsh-agent-preset-registry:495–515、632–711 | 同版本 preset 的 tree/key 被多个 Agent 共享；插件不是每 Agent 一实例。`mount(agent.ctx)` 绑定父层；`composeFrom` 让 child 加入相同 generation，不自动继承 parent 的 Agent overlay。 |
| 发现与事件 | dsh-agent:512–615 | `agent/created` 是 awaited serial；`agents.list()` 可附着已有 Agent。`agent/disposed` 为不等待异步返回的 contained emit，不能作为保证 drain 的唯一边界。 |
| resources 与 instructions | dsh-mcp-resources:118–177；dsh-system-prompt:245–300、356–398 | providers/sections 可通过 agent.ctx 注册；resources dispatch 合并 exec.agent 层。工具 prompt providers 是拼接，不是同名 shadow。祖先/global MCP 内容仍可能继承。 |
| cwd | dsh-working-directory:30–40、76–119、134–163；dsh-session:1818–1827 | Session header.cwd 是创建事实；workingDirectory 是可变的当前目录，ensure 可回退默认/恢复原目录。不能拿 ensure 的结果当授权。 |
| realpath | dsh-workspace:20–50 | 规范化要求完整绝对路径、实际存在与 realpath。阶段 A 不据此冒充已完成 owner 绑定/Workspace registry 集成。 |
| close 所有权 | dsh-agent-loop:1703–1733；dsh-agent-preset-registry:675–679 | Agent teardown dispose scope 后才 detach/发 disposed；必须显式在 owner effect 中取消/关闭连接并保留 plugin-owned disposer，避免依赖迟到事件。 |

## 4. 可执行 fixture 与验证设计

运行于实际 Desktop Electron/公开 Cordis 模块，临时 DSH_HOME；复用仓库实际 runtime 测试导入模式。Host services、真实 Agent factory、真实 preset registry 和 MCP adapter 均从安装包加载。没有 LLM 请求，fake LLM 只供工厂初始化依赖；测试不启动模型 loop 的对话。

1. 同 preset generation 下创建真实 A/B Agent 与 child；验证独立 scope key、共享父层、child 自己的 cwd/overlay，不把 fake Agent 执行算成通过。
2. 同逻辑服务器、相同 raw tool name，A/B 使用不同描述/schema/独有工具。实际 SDK stdio transport 调用两台 fake server，逐页完整发现目录；adapter 注册到各 Agent ctx。
3. 从实际 assemble context 比较 tool schemas、resources/providers、instructions；自身正证据与完整反向集合检查。foreign cursor/URI 由自己的连接拒绝，不切换目标。
4. 调用通过实际 tools.execute，custom call 校验 exec.agent 对应 owner；覆盖正常调用、MCP isError、取消、关闭。检查所有 tools/call tag 与 server 目标、dispatched 写集合，而非抽样。
5. owner disposers 卸载再重附已有 Agent，验证不留旧注册；测试同 preset 的 Agent 不互相清除，child 不借 parent overlay。空会话 preset 切换与 retired generation 生命周期若 API 可用则核验，否则明确记缺口。
6. 新旧目录语义、Agent/connection teardown 和异常回滚验证。每条断言失败必须非零退出；outer test 检查报告与完整请求日志。

fake server：newline JSON-RPC stdio，支持 initialize/tools/resources/templates/ping/cancel；A/B 不透明 cursor、指令和 schema；日志 UTF-8 JSONL 包含完整 request/response/dispatched/cancel/exit。日志只落测试指定的绝对临时路径；stdout 只写协议。

## 5. 未验证闸门与后续批次

生产插件文件结构、依赖打包与 bootstrap/preflight 集成尚未批准。以下不得被 fixture 的通过替代：owner-only 设置与 realpath workspace 绑定、legacy global MCP 冲突检测/迁移、完整 route/config epoch 与 single-flight 状态机、限制/idle 回收、真实 PHEditorPortal 的项目身份与显式 env/BAT、恢复与跨 child provider 的实际 GUI 流程。身份校验不是脚本或文件系统沙箱。

阶段 B/C/D 需独立确认；不能在阶段 A 后自动安装或改活动配置。若 public scoped API 无法达到隔离门槛，应记录最小 host 扩展需求，不通过全局 union/interception 降级。

## 6. 运行结果

### 6.1 复现方式与结果

核验日期：2026-11-20（Asia/Shanghai）。使用第 2 节安装基线；最终完整版本连续独立运行 3 次，均 `PROCESS_EXIT=0`，每次 node:test 为 1 pass、0 fail、0 skip。三个脚本的 Electron `--check` 通过。`git diff --check` 通过；仓库已有 LF/CRLF 警告未修改处理，该命令不覆盖 untracked 文件，新增文件另做内容与范围检查。

从仓库根目录运行；使用 `Start-Process -Wait -PassThru` 取得 Electron 的真实退出状态（GUI executable 在 Windows PowerShell 中直接 `&` 调用不可靠地设置 `$LASTEXITCODE`）：

```powershell
$electron = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\DeepSeek Harness.exe'
$env:ELECTRON_RUN_AS_NODE = '1'
$probe = Start-Process -FilePath $electron `
  -ArgumentList '--test tests/workspace-mcp-runtime.test.mjs' `
  -NoNewWindow -Wait -PassThru
if ($probe.ExitCode -ne 0) { throw "Workspace MCP probe failed: $($probe.ExitCode)" }
```

`OOLONG_TEST_ELECTRON` / `OOLONG_TEST_RUNTIME` 可指定待核验安装体；不存在 Desktop 时 outer test 明确 skip，不能当作隔离通过。outer 使用安装 Electron、`--expose-internals` 和完整 report 验证，不只判断一个 PASS 字符串。

每轮完整证据：3 个正常 Agent（A、B、A 的 B-workspace child）、1 个故意 setup 回滚的未发布 Agent；7 个 caller-owned 主连接，每个另有 SDK 自动协商的 disposable sibling。12 个具名 checks；21 条完整 tools/call tag 与预期集合完全相等；业务写集合严格为 `A:a-write`、`B:b-write`，所有主进程 exit.writeCount 合计 2；取消通知 3 条；LLM 调用 0。

2026-11-25 边界补记：这里的 B-workspace child 是 fixture 显式创建 B 的 immutable Session header，不等于当前真实 Host 的 `subagent({cwd:B})` 委派。实际本地委派保留父 header.cwd，只把请求 cwd 用于可变执行目录；跨根 cwd 在生产 caller 中拒绝。此原型不证明普通委派能自动跨工程授权，详见[现场调用链与原方案差异](<13-工作区MCP实现与验收.md#L174>)。

runner 输出 `WORKSPACE_MCP_REPORT <JSON>`，内含安装源码 hashes、三份完整 assembly、所有执行记录和所有进程 JSONL；outer 独立检查逐进程 seq/time、完整 tag/业务写集合、分页与取消。成功后 outer 打印较小的 `WORKSPACE_MCP_VERIFIED` 汇总。临时 DSH_HOME 与日志在校验 canonical 删除目标后清理；本批未新增永久证据文件。需要保存原始证据时，应在另获文件范围批准后保存 runner stdout，不能把汇总或少数样本冒充全量日志。

### 6.2 已通过的边界

| check | 实际证据 | 结论边界 |
| --- | --- | --- |
| real-agents-shared-generation | 实际 ReactLoopAgent factory；三者 scope key 各自为 Agent；同 preset sentinel 可见；child 未附着前无 parent MCP overlay | 同 preset 共享 generation 不阻止 Agent scoped 注册；child 路由仍须独立绑定 |
| captured-callback-owner-guard | 捕获 A definition/provider，用 B 或缺失 principal 执行均被 owner check 拒绝 | 覆盖 callback/exec 边界，不冒充已集成生产身份认证 |
| full-model-catalog-isolation | 实际 assembleContextFor + systemPrompt.assemble；自身 tool 名/描述/完整参数 schema/instructions 正证据；foreign target 与 global MCP 缺席 | 空白 host fixture 中成立；未证明 live profile 没有祖先/global 泄漏 |
| resources-cursors-and-foreign-rejection | resources/templates 的完整两页与各 connection 原始目录一致；同 URI 按 caller 返回；foreign URI/cursor、缺服务器、foreign tool name 拒绝 | foreign 参数会进入自身 server，由 server 在业务 dispatch 前拒绝；不宣称 host 对 target const 本地校验 |
| errors-and-cancellation | MCP isError 成为实际 ToolRuntime 错误；预取消 write 未上 wire；hold 的 gate release 正常；活动 hold 取消记录 | 取消不能回滚已 dispatched 的写，未测试取消竞态的所有时序 |
| cwd-is-not-authorization | 实际 workingDirectory.set(A, B)；当前 cwd=B、原 header=A，原连接与重附着仍为 A | routing 用固定 fixture binding，不取当前 cwd；通知注入没有引发 LLM 请求 |
| preset-switch-overlay-gate | select(blank) 使 shared sentinel 消失，但 Agent MCP overlay 仍在；select(fixture) 恢复共享层 | 这是生产待实现的明确闸门，不是自动回收成功 |
| owner-unload-and-reattach | 精确贡献 disposer + 取消/drain/close + 子注册 fiber dispose；完整枚举三个 live Agent 重附；捕获旧 callback 无法再发请求 | 测的是插件卸载的显式模拟，不是实际文件 HMR/profile 重载 |
| retired-generation-leases | unregister preset 后已有 Agent/lease 继续持有旧 generation，生命周期按 handle/lease 清理 | 不代表 route epoch 已实现 |
| real-agent-teardown | 真实 handle.dispose 在返回前关闭 caller connection；取消 in-flight hold；另一个 child 仍可调用 | owner effect 有效，不依赖不等待异步的 agent/disposed 事件 |
| real-factory-setup-rollback | setup 已附着连接后抛错；Agent 不发布、贡献与连接均回收 | factory 回滚实际覆盖该原型附着路径 |
| complete-wire-and-write-sets | 全量调用 tag、response/取消 suppression、逐 PID 日志、退出、业务写集合核对；所有 fixture PID 以 kill(pid,0) 得 ESRCH | 无重放/跨 caller 业务写的本轮证据；不是通用生产故障状态机证明 |

### 6.3 实际失败与修正记录

1. 首次 cleanup 断言把 Windows temp 的短路径与 canonical 长路径比较，遮住原始失败。改为先 realpath(tempRoot) 再 mkdtemp，并保留原异常日志。首次残留临时目录已核对绝对目标且非 reparse point 后清理。
2. 原始 scope ctx 直接访问 `.tools` 报 `cannot get property "tools" without inject`。改为 scope 下声明 inject 的贡献插件，经 inner 注册，等待 fiber 启动并检查状态；不是改用 global 服务规避隔离。
3. 实际 MCP SDK 2.2 的 listTools/listResources/listResourceTemplates 无 cursor 时自动收集全部页面，nextCursor 被清除。原先手动分页假设失败。发现目录与 resource provider 改用实际 `client.request({method, params}, options)` 逐页请求，保留 opaque cursor 测试；同时单独断言无 cursor SDK 调用的聚合结果与完整目录一致。
4. SDK 在主 stdio 连接前启动 disposable sibling 发送 `server/discover`；fixture 回 -32601 后进入 legacy initialize。两进程写同一日志，seq 分别从 1 开始，不能按整文件断言单一序列。改按 PID 校验，主进程仍强制 exit/pendingCount=0；Windows 强制终止 sibling 可能没有 exit hook，以 PID 已不存在确认，并限定它没有 tools/resources/业务 dispatch。
5. 反向集合最初把 foreign-arg 与 foreign-name 一并假定不上 wire，实际 foreign-arg 会发往自己的 server。改为精确区分：foreign-name、预取消、伪造 owner、闭合旧 callback 不发送；foreign-arg 的请求/错误必须记录，但不得发生业务 dispatch 或写。不放宽完整集合与精确写次数断言。
6. 一次 PowerShell 重复运行包装把空 `$LASTEXITCODE` 当成失败，尽管测试 TAP 已 pass。随后用 Start-Process 的 ExitCode 真正等待与判定，最终独立重复三轮成功。

### 6.4 下一批建议（未执行）

阶段 B 应先另行批准最小生产插件结构与测试文件范围，然后实现 Workspace owner 授权/规范化绑定、共享插件对 Agent 生命周期的附着治理、不可变 route/config revision、连接 generation pinning 与 single-flight、preset 切换/HMR 双 owner 撤销、资源与目录页 revision 约束、legacy global MCP 的 fail-closed 检测。继续只用 fixture 验证并发 acquire、改配置中的 held call、断线、取消、无重放、限额与 idle 回收。

之后才到阶段 C 的只读 live PHEditorPortal 项目身份核验；GUI、迁移与安装属于阶段 D，需单独批准。本批没有安装、没有改活动 profile、没有调用真实 MCP/UE，也没有启动替代 Web 服务。
