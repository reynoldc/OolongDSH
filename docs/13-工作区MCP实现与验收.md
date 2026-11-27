# 工作区 MCP 实现与验收

最新状态（2026-11-25 15:29）：最终源码与实际安装一致，手动重开已核验；用户回传 E 根会话本次 discovery／describe／bridge_ping 成功，E 工程身份／PID／instance 明确；完整 live scoped 目录、D 离线不回退 E、顺序切换 Editor 后 D 正向／E 拒绝，以及 GUI 冲突／删除恢复仍待验收。跨目录子代理实际保留父不可变 header，cwd 只改执行目录；用户已明确确认按当前 Host 安全边界验收（工程内路由、跨根拒绝、跨工程用根会话），已更新原方案。详见末节，未把用户回传当成本会话直接 wire 观测。没有新增重装、Host 核心修改、Editor 生命周期或业务写。

首次阶段总结（2026-11-24，历史快照）：阶段 B–D 源码、打包接入、禁用式迁移工具及停写离线完成脚本已完成；最终自动测试通过。用户已完成实际离线安装／精确禁用旧 E 全局行，并手动重开 Desktop；已核对成功回执、当前 patch hash 与安装源码一致性。真实 owner GUI 已分别保存 E／D 绑定；用户进一步启用 E 并确认刷新后两份保留，实际 settings 文件总 revision 4，两份均启用／strict／phep。D 保存错误已由实际 DOM 只读诊断定位为服务器名称前导空格，用户删除后保存成功；无需代码修改或绕过校验。11-24 的 E adapter 严格身份核验已通过，但不代表实际会话验收；18:20 的 D／E 子会话未获得 scoped 工具，未调用身份探针；同刻进程核对无存活 Editor，尚未定位工具缺失原因。剩余真实 GUI 冲突／删除恢复交互、D／E 实际会话隔离与在线身份验收。没有 Editor 启动、重启、PIE、编译或工程业务写授权。

## 实施契约

- 阶段 A 的实际 scoped API 证明见[接口核验](<12-工作区MCP阶段A接口核验.md>)；总体要求仍以[方案](<11-工作区MCP路由与工程隔离开发方案.md>)为准。
- 通用核心独立于 PHEP：owner 设置文档与 revision、真实 Agent／Workspace caller、每 Agent 独立连接、single-flight、资源与指令 scoped 发布。校验器从注册表注入，严格模式没有校验器就拒绝。
- 可信路由取已注册 Workspace 和当前存活 Agent 的实际不可变 session header；工作目录只用于边界检查，cd 不改绑定。真实 header 必须 canonical 等于 Workspace 实体；普通会话还需 registry membership；子代理使用实际 `agents.isOwnedBy` 的运行时所有权，不能只看持久 parentId。
- 未设置的工作区保持 dormant；不继承 Host cwd、不 fallback 旧 E 连接。配置 revision 变化同步撤销旧目录，abort 旧 generation；旧工具／游标／URI 不复活。MCP URI 用 owner generation 包装，模型必须使用当前目录返回的新 URI。
- 每次发送都固定原 record，前后复核 snapshot／revision／epoch；任何超时、失联或发送后失效不得自动重放。已发送的业务请求失败显示结果未确认，不宣称远端回滚。
- owner RPC 所有方法必须有明确 owner principal；缺 principal 与非 owner 都拒绝。配置命令只存在机器本地设置，不作为模型工具参数。GUI 不编辑 env，也不显示 env 值。
- 同名全局／preset 工具和 resource provider 仍存在时拒绝发布；迁移前新路由不得与旧全局 PHEP 同时开放。
- PHEP 校验器先规范化本地工程／BAT／cwd／env，随后在同一连接按实际 public meta 工具发现 gateway 和 schema；业务前重新核对 project identity 与 pinned instance。缺字段、旧 unguarded、错误工程、offline 均失败关闭。

## 当前验收记录

### 已通过

- 最终组合：`node --test tests/workspace-mcp-router.test.mjs tests/workspace-mcp-phep.test.mjs tests/workspace-mcp-client.test.mjs tests/workspace-mcp-production.test.mjs tests/workspace-mcp-migration.test.mjs tests/runtime.test.mjs`：81 项，0 失败、0 跳过；其中 migration wrapper 另外执行真实 bundled YAML 子进程 27 项，全部通过。该计数不是 live 工程测试数量。
- [生产 harness](<../scripts/run-workspace-mcp-production.mjs>) 和 [生产测试](<../tests/workspace-mcp-production.test.mjs>) 使用安装体的实际 Electron 44.7.0／Node 24.21.0、Agent、Session、WorkspaceRegistry、Scope、ToolRuntime、SystemPrompt、MCP SDK，以及当前 production router/store；Workspace 的 storage medium 是私有内存，不是活动持久化。模型调用为零。实际 A／B／child prompt 工具隔离、callback 与 schema、资源 URI／template／cursor、cd 不重绑、同步 revision 撤销、旧全局冲突全部通过；9 个连接，8 个业务 wire 请求，fake 写集合仅 `A:a-write`、`B:b-write`，全部自有 fixture PID 退出。fake 写不是 UE 工程写。
- [路由回归](<../tests/workspace-mcp-router.test.mjs>) 18 项通过：包括 initial snapshot 中 owner 替换、取消不误伤健康 waiter／ready generation、旧连接通知不撤销新 generation、响应后失效不交付旧成功、scope 发布中撤销，以及最后 caller await 中删除 Workspace／membership 时业务 wire 请求为零。保存文件的 malformed binding 被拒绝且不部分加载。
- [owner／client 测试](<../tests/workspace-mcp-client.test.mjs>) 12 项通过，实际 TypertGateway 与 ClientRemoteService mount/read/save/removeBinding 通过；缺 principal、非 owner 拒绝；env 不返回，冲突不重试，刷新不覆盖草稿。这不代替浏览器视觉验收。
- [PHEP 测试](<../tests/workspace-mcp-phep.test.mjs>) 46 项通过，覆盖严格控制协议、错误工程／实例／schema、环境冲突、目标字段与路径祖先边界；精确断言每轮 discovery／describe／identity 为 `15s / 15s / 90s`，90s ping 期间取消仍拒绝且不重试。严格 preflight 及返回后验证均固定同一连接，没有自动重放；不能将这些测试称为服务端原子业务写授权证明。
- [Loader 回归](<../tests/runtime.test.mjs>) 3 项通过：实际 Electron 完整源快照、MCP-only、旧三包已安装快照。读取 owner 设置时 connections／pending／owners／requests／Agents 均为零，本机 settings 不变。 [bootstrap 安全测试](<../tests/bootstrap.tests.ps1>) 40 项通过：所选 builder／打包范围、旧三包保留、settings 保真、失败回滚；仅 synthetic home，未安装活动 profile。
- [迁移工具](<../scripts/migrate-workspace-mcp.mjs>) 已用真实 Desktop Electron 在活动 desktop **dry-run** 精确匹配旧 E 直连行；结果 `disable-only / exact-match / binding:not-created / connection:not-attempted`。未 prepare、apply、recover，没有活动文件写入。普通 shell Node 无法读取安装 ASAR 内 YAML 时会以 `YAML_UNAVAILABLE` 拒绝；实际执行须使用 bundled Electron 加 `--expose-internals`，不以换 parser 绕过。

### 实际 D／E 只读核验：首次旧预算失败记录

[受控脚本](<../scripts/verify-workspace-mcp-live.mjs>) 仅准许 `tools/list`、`resources/list`、`resources/templates/list` 及 editor bridge_ping 的发现、describe、gateway 调用；不是通用 Editor 客户端。分别使用各工程自己的 BAT、canonical cwd 与严格 env：

- `D:\ProjectH`：24 个 MCP meta／gateway 名称、6 个 resource、1 个 template；目录 SHA256 `a9e4eddc2d6674c416c9fb0d69273c8a4844406ea079d326e76672eaae7568eb`。
- `E:\ProjectH_MS`：相同目录数量，目录 SHA256 `1b19c169bab7600ae0207367e3804f81dcb4c3e7dc94eba5f663864716887824`。
- 两端 `list_tools(editor, bridge_ping)` 与 `describe_tool(bridge_ping)` 兼容；真正 `editor_tools {op:bridge_ping,params:{}}` 均超过 15 秒得到 `REQUEST_TIMEOUT`，严格校验报告 `WORKSPACE_MCP_IDENTITY_UNAVAILABLE`。没有得到 project_file／project_id／editor PID／instance，因此不能宣称双工程远端身份正确，也不能推断 Editor 必然离线或给出根因。最后一轮自有 gateway PID 41316／60992 已退出；没有终止既有全局 E gateway。

BAT 会先执行 `activate-runtime`，必要时复制到插件 Intermediate runtime／staging；此次允许的是受控 gateway 启动和 Editor 只读调用，不应把 BAT 启动包装成“机器文件零写入”。未执行 Editor lifecycle／PIE／UE 编译或业务写。后续只读定位已获授权；Editor 生命周期仍未授权，不能为了让 strict 通过降级模式。

### 只读诊断续报与预算修正契约

2026-11-21 13:46–13:49（+08:00）现场只有 E Editor PID 34280，loopback 37291 在监听；其他默认候选 37292–37300 没有 listener，D 无 Editor。向 37291 的一次直接 v1 `bridge_ping` POST（Content-Length、禁用 proxy）在约 699 ms 返回 HTTP 200／ok=true，request_id 匹配；project_file 为 `E:/ProjectH_MS/ProjectH.uproject`，project_id 为 `de70c93adce81c52d18221a22fc554bce1da0224`，instance 为 `986f44a2435bf5451b54b0aae9b7684c`，PID 为 34280。第一次 PowerShell `-NoProxy` 参数不支持而失败在发送前，改用 HttpWebRequest.Proxy=null 后仅发送一次；没有请求重放。

随后在[受控诊断脚本](<../scripts/verify-workspace-mcp-live.mjs>)加显式 `--diagnostic-bridge-budget`，仅把桥身份控制调用预算暂设 60 秒并记录各 call 耗时，不改变 production validator、不发业务／生命周期操作。D 首次 ping 在 18,430 ms 返回 `EDITOR_NOT_STARTED`；E 首次在 18,618 ms 返回 guarded v1 正确 project／instance／PID，第二轮同连接 preflight ping 仅 327 ms。两条自有连接均关闭。整体脚本仍 exit 2，因为 D 不在线；不能宣称双工程通过。

结合实际 C#：无 selected instance 时，成功匹配首口也继续串行探测全部 10 个候选口（每口上限 5 秒），发现后业务 HTTP 上限 30 秒。实际首次严格身份控制已经证明需超过旧 15 秒预算，且当前 E HTTP/主线程队列能处理 ping；不再把 E 超时推断为 Editor 离线。尚未逐口计时，不能把约 18 秒精确归因于某个端口、某一线程或每口固定时长。

**修正前契约**：仅 validator 的 `editor_tools bridge_ping` 身份控制预算设为有界 90 秒（最多 10×5 秒发现＋30 秒 HTTP＋10 秒余量）；list_tools／describe_tool、stdio connect／catalog 和通用业务默认仍为 15 秒。保持原 signal 取消、同连接／同 generation、严格身份与响应后校验、无 fallback、无重放。定向测试须验证两轮控制调用都是 `15s / 15s / 90s`，探测失败撤销 proof、取消照常拒绝；修正后用不带诊断 flag 的真实 E 核验，而 D 必须继续失败关闭，等待用户手动启动。

### 预算修正后的常规 live 结果

2026-11-21 13:51–13:52（+08:00），[production validator](<../bundles/workspace-mcp/lib/phep.js#L66-L86>) 已按前述契约落地；[受控脚本](<../scripts/verify-workspace-mcp-live.mjs>)**没有**使用 `--diagnostic-bridge-budget`，外层取消预算为有界 120 秒，不截断内部 90 秒身份预算。D 首次 ping 18,259 ms 返回 `EDITOR_NOT_STARTED`，validator 拒绝 proof；E 首次 18,652 ms，第二轮同连接 321 ms，initialize 与 beforeRequest 均通过 guarded v1 校验。E canonical project 为 `E:\ProjectH_MS\ProjectH.uproject`，projectId `de70c93adce81c52d18221a22fc554bce1da0224`、editorPid 34280、instanceId `986f44a2435bf5451b54b0aae9b7684c`、schemaHash `d746974fa9afd5e9`。两端 catalog fingerprint 与前述一致。

自有 gateway PID 52960／15616 在 finally 全部关闭；其后 Get-Process 同时核对这些与前轮 34312／54188 均不存活，未终止旧全局 gateway。脚本整体 exit 2 已调查为 D 离线导致 `status:incomplete`，不是 E 验证失败；不能宣称双工程 live／活动 Host 路由通过。普通业务默认预算仍 15 秒，未发送业务操作、未自动重放。

### 路由层预算边界补充契约

最终检查发现[router request](<../bundles/workspace-mcp/lib/router.js#L76-L99>) 把一个 15 秒信号同时覆盖身份 preflight、业务及返回后的身份复核，仍会截断独立 validator 的 90 秒控制预算。**修正前契约**：有 validator 的请求保留 record generation／调用者 signal，身份控制由 validator 自身有界控制；仅在实际业务 rawRequest 前创建新的默认 15 秒业务信号，业务返回时仍检查该信号和 route，返回后 identity 校验再使用原 record／caller 信号。没有 validator 的通用请求保持现有整体 15 秒。业务超时、发送后身份失败继续 RESULT_UNKNOWN、撤销旧 generation、不重放；身份阶段取消／配置改变发送前 wire 为零。回归须证明 timer 在业务 send 才创建、两个身份阶段不借用该 timer、业务 timeout 仍 15 秒且真实到期失败。

已按契约落地。新增两项路由回归通过：捕获 timeout 创建点，证明前置 probe 无业务 timer、实际 send 使用 15 秒、返回后 probe 不受已完成业务 timer 后续到期影响；缩短 synthetic timer 触发真实业务超时，报告 RESULT_UNKNOWN／撤销连接且 wire 只一次，caller 在身份阶段取消仍零额外 send。通用 unverified 路由计时未变；最终生产 harness 与完整组合 81 项全部通过。此层由 production router＋synthetic transport 回归证明，不冒充活动 Host live 测试。

### 已完成的停写离线执行交接

[完成脚本](<../scripts/complete-workspace-mcp-install.ps1>) 已实现 PS5.1 `ShouldProcess/-WhatIf`、保守的 Desktop／所有 Node 与疑似 CLI／profile writer 进程守卫、CIM 失败关闭、bundled Node/pnpm/实际 Electron 路径与无 reparse 祖先检查。只选择 `@local/dsh-workspace-mcp`，bootstrap 期间仅进程级设置 `npm_config_offline=true`，缺缓存停止；随后精确 E legacy dry-run、唯一 private backup prepare、当前／备份 before hash、显式 apply、最终 disabled dry-run、真实安装私有快照诊断，以及成功专属 `outcome.json` 回执。已禁用时不再次 prepare/apply，仍验证并生成新 bootstrap 回执。

[执行脚本测试](<../tests/workspace-mcp-install.tests.ps1>) 最终在真实 Windows PowerShell 5.1.26100.9818 下 35 项 synthetic 全通过：mock 安装链、空格路径、精确 override、WhatIf/进程拒绝零写、离线 env 恢复、每阶段非零、prepare hash drift、rename 后 apply 非零不回滚、Desktop 重开后拒绝后续阶段／成功回执。只运行复制 Node 与私有 fixture，无真实 Desktop install／迁移。最终组合 81、YAML 子进程 27、bootstrap 40、离线 wrapper 35 均全通过，`node --check` 与 `git diff --check` 通过。

完全退出 Desktop（含托盘）与 CLI／Node／其他 profile 编辑器后，在仓库根的**外部 PowerShell**执行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\complete-workspace-mcp-install.ps1
```

需要预演时加 `-WhatIf`；它仍先检查停写，不绕过守卫。脚本不会 kill/restart Desktop、创建真实 Workspace 或绑定，也不会重试／自动迁移 recovery；bootstrap 固有失败配置恢复仍保留，包目录不保证回滚。进程快照不构成 OS 锁，不能阻止非协作 writer 在单体 bootstrap 或 hash→rename 中间出现，用户必须全程保持停写。失败时保留输出的阶段、backup/artifact roots、migration backup 和 before hash，安装或 patch 可能已经变化，不能盲目重跑。备份可能含秘密，不公开内容。

SUCCESS 回执状态为 `offline-complete-gui-live-pending`；只能在成功后由用户重开原 Desktop。它没有证明原 GUI、真实绑定持久化或双工程 live。11-21 当时尚未运行真实安装脚本，现场只运行 `-WhatIf`，实际进程守卫发现正在运行的 Desktop／Node／疑似 CLI，预期 exit 1 拒绝；已调查该退出不是脚本实现错误，manifest／patch／workspace settings 的 SHA256／缺失状态前后均一致。没有 kill，也没有进入安装／迁移阶段。

### 安装与最终验收门槛

1. 关闭所有会写 profile 的 Desktop／CLI／编辑器后，备份真实 manifest、patch、locks、metadata、机器设置；备份可能包含 env 秘密，不能公开其内容。
2. 经确认只运行 `bootstrap.ps1 -Profile desktop -SelectedBundles '@local/dsh-workspace-mcp'`，不全量打包其他未验收修改。安装不会自动迁移旧行。新 store 的路径由实际 `profileContext.dir` canonical 解析；当前 desktop 对应 `C:\Users\reynoldchen\.dsh\profiles\desktop\workspace-mcp.settings.json`。
3. 迁移工具只禁用已确认 `mcp-ph-editor-portal / dsh-mcp-client / PHEditorPortal` 的 E BAT＋E cwd＋空 args 行；prepare／apply 要显式 backup、before hash、`--allow-active-profile`。不离线创建 Workspace、不写绑定；真实已注册 Workspace 由 owner RPC `save` 配置，删除 RPC 是 `removeBinding`，不是 lifecycle 保留名 `remove`。
4. 完整退出 Desktop（含托盘）并重开，验证既有 GUI `http://127.0.0.1:4978` 的实际 owner 设置页、无绑定 dormant、旧全局消失、已注册 D／E 正确分离，以及保存／移除／冲突恢复。不启动替代 server，不承诺 HMR。
5. live bridge 身份恢复后，重复两个工程的只读 project／instance 核验；未经授权不增加业务写测试。迁移 recovery 只恢复旧 patch，可能重新启用不隔离的全局 E；不恢复 node_modules 安装树。迁移采用独占锁、hash／mode 守卫和 atomic rename，但不能对非协作外部编辑器承诺 OS 级 hash-CAS；必须停其他 writer。

### 11-24 实际安装／手动重开证据

用户报告离线执行完成。[成功回执](<C:/Users/reynoldchen/.dsh/profiles/desktop/oolong-backups/workspace-mcp-disable-20261124-165154-4109c90fa2a04da0ab786a2fe454589d/outcome.json>) completedUtc 为 `2026-11-24T08:52:11.4699079Z`（本地 16:52:11），状态 `offline-complete-gui-live-pending`、legacy `already-disabled`、installedActivation `passed-private-snapshot`、binding `not-created`。Desktop 主进程启动为本地 16:55:08，晚于离线成功；原应用当前 GUI 为 `http://127.0.0.1:5181`，没有另启 server。

实际 [legacy 行](<C:/Users/reynoldchen/.dsh/profiles/desktop/cordis.patch.yml#L692-L703>) 已 `disabled:true`，command／cwd／args 仍是已确认的 E 行；当前整个 patch SHA256 与回执 afterHash `79f5a7b30cb3f70c3a4bf6b92a2f5129dcd2998adb97e6e917e40b7152103cf5` 完全一致。[安装包元数据](<C:/Users/reynoldchen/.dsh/profiles/desktop/node_modules/@local/dsh-workspace-mcp/package.json>) 为 0.1.0；index、patch、README 和 8 个 lib 文件字节 hash 均等于已验收源码。package.json 字节差异已调查为格式化，JSON 语义完全相同。workspace-mcp.settings.json 不存在，因此尚无真实绑定持久化证据，不以离线回执当 GUI／活动 Host 证明。

未登录的普通 HTTP 探测当前 GUI 返回 401；已调查为需要 owner 浏览器鉴权，不请求凭据、不绕过认证。HTML/DOM／设置页尚未读取，需在用户现有已登录 GUI 验收。当前 E Editor PID 58584，启动本地 16:57:01，命令行对应 E ProjectH.uproject；无 D Editor。该进程现场不等于远端身份 proof，不能沿用 11-21 的旧 PID／instance。只读核对没有改活动 profile，也没有终止／启动 Editor。

### 11-24 当前 GUI／adapter 续验

用户在当前重开的原 GUI 设置页确认：“工作区 MCP”可见，已登记工作区下拉同时存在 D／E。这是用户实际界面确认，不是代理已取得 DOM／截图或已完成保存交互证明；下一步由 owner 页保存真实双工作区绑定，settings 文件当时仍不存在。

17:02:51–17:03:25（+08:00）再次使用同一[受控只读脚本](<../scripts/verify-workspace-mcp-live.mjs>)，不带 diagnostic flag。E 首次 ping 18,934 ms、同连接第二轮 327 ms；strict initialize＋beforeRequest 成功，projectId `de70c93adce81c52d18221a22fc554bce1da0224`、editorPid 58584、instanceId `3bfa7fc14b6dd0c6a852c58ed48ca084`、schemaHash `d746974fa9afd5e9`。D ping 549 ms 明确 `EDITOR_NOT_STARTED`，失败关闭。两端目录都是 24 tools／6 resources／1 template，E fingerprint 与 11-21 相同，D 当前为 `a8d41199c58a8f67c88519be49e296900ca92da24d5c8afef1727d75e17736a8`，不能把旧 hash 当永久常量。整体 exit 2 已调查仅因 D 不在线；这仍是 adapter proof，不是活动 Host 会话路由通过。

两端 connectionClosed=true，实际 Get-Process 再核对自有 gateway PID 15404／59216 均不存活；没有终止其他进程。双工程 ProjectH.uproject／标准 BAT 均存在，未发送任何业务／lifecycle 操作，没有写绑定。

### 11-24 owner GUI 实际保存／字段排查

用户在原 GUI 保存 E 成功，保存 D 时出现前端 `error.binding` 提示；用户截图显示实际“工作区 MCP”页。已安装 client 与源码生成 artifact SHA256 一致，D 工程／BAT／启动目录存在，标准 D 字段用已安装 client 的 validateDraft 复验通过，不能把该错误归因于 D Editor 未启动。后续用户在浏览器运行只读、限定该表单的 DOM 诊断，实际 serverName 为 `" PHEditorPortal"`、edgeSpaces=true；command／cwd／projectFile 无隐藏字符，identityMode=strict、validator=phep、enabled=true。前导空格不符合服务器名正则，前端保存前拒绝符合契约；没有修改源码或通过 RPC／文件绕过校验。

用户删除该空格并报告保存成功。实际[本地 settings](<C:/Users/reynoldchen/.dsh/profiles/desktop/workspace-mcp.settings.json>)已读取：version 1、总 revision 2，E workspaceId `994ad5ac-2f29-4d54-8175-6f3d6d2f9bfc`、D workspaceId `cbd042f7-9f10-4072-bdbc-7d4553aecff2`，分别固定各自工程 BAT／cwd／uproject，args=[]、strict／phep。D enabled=true／绑定 revision 2；E enabled=false／绑定 revision 1。这证明真实 owner 页保存和实际持久化，不等于刷新后的 UI 状态、E 已启用或真实双会话路由已通过；待用户在 owner 页启用 E，并刷新核对两份绑定，仍不直接写活动 settings。最新只读进程核对 E PID 58584 仍存活、无 D Editor。

### 11-24 双启用／刷新确认与真实子会话尝试

用户确认“E 已启用，刷新后两份都在”，并选择已手动打开 D 继续验收。再次读取实际 settings：总 revision 4；D 绑定 id／workspaceId 不变、enabled=true、revision 2；E 绑定 id／workspaceId 不变、enabled=true、revision 4，各自 BAT／cwd／uproject、args=[]、strict／phep 均保留。没有代理直写 settings，也没有重跑安装。这是用户刷新交互确认＋文件实证；尚未验收双窗口旧 revision 冲突及删除恢复。

随后由本会话分别创建指定初始 cwd 的真实子会话 D（`527c458b-f4e8-412c-826e-c504105dafec`）与 E（`dd0e0996-8c7f-44e0-9085-684ab94bda10`），限定可见 scoped 目录／schema／bridge_ping，禁止替代 Host、fixture、脚本和 raw MCP 旁路。两个子会话的 working_directory 只读返回分别为 D／E；实际可见 `mcp__PHEditorPortal__` 工具列表均为空，也未提供 MCP resource list API。因此未调用 discovery／describe／ping，未取得 projectId／PID／instance；不能把工具缺席当成插件未安装、身份通过、完整隔离或已证明失败关闭。

18:20:34（+08:00）的只读 CIM 快照及再次 `*Editor*.exe` 名称核对均未见 Editor，和先前 E PID 58584 存活快照不同；没有代理启动／停止／终止进程，不推断 Editor 为何退出，也不把用户“已打开 D”当作在线 proof。下一步核对用户当前 Editor 现场与 owner 页 runtime 状态，再区分目标不可用和真实模型工具注入问题；必要时在 GUI 新建实际 D／E 根会话验收，不能用 cd 或切换页签冒充不可变会话路由。

### 11-24 20:24 单 Editor 分时验收／状态语义修正（进行中）

用户明确 D／E Editor 不能同时开启，目前只启动 E；在线验收改为分时进行：当前 E 正向及 D 离线拒绝，之后用户手动切换到 D 再验收，绝不代启动／停止 Editor。20:24:25（+08:00）只读 CIM 见 E UnrealEditor PID 52096、创建时间 19:21:09；settings 总 revision 4，D／E 均启用 strict／phep；安装 router／client artifact SHA256 仍与仓库相等。

新 E 初始 cwd 子会话 `a9686a0f-59c5-46b4-8c47-aabe7ea613ba` 的实际 `mcp__PHEditorPortal__` 工具仍为空，未提供资源 API；未调用探针、未取得身份字段。此时 E Editor 在线，因此不能再把本轮工具缺失单独归因于无 Editor，也不能据此判定 Bridge 离线；仍需 GUI 中真实 E 根会话的工具证据。

用户刷新 E owner 页，报告“已配置，不可用，远端身份：连接就绪 · 已验证”。源码已核对：远端状态过滤所选 workspaceId／serverName，但“不可用”来自 router 全局历史 `lastError`，其成功路径不清除此历史字段；任意其他会话失败或之前失败都可能与当前 E ready 并存。未观察实际错误 code 或对应 Agent，不推断具体失败来源；ready／verified 文本也不独立证明当前测试会话的工具暴露或实时实例身份。

最小修正计划：仅在已有 client 源码把这条全局历史提示改为“路由器曾报告错误（可能来自其他会话，不代表所选配置当前不可用）”并保留对应英文；不清空全局错误、不以 E 成功覆盖 D 失败、不改状态 RPC／router 路由或校验，不显示原始异常或配置秘密。已有 client 测试补充“全局历史错误＋所选 E ready／verified”的渲染与无历史时不提示回归，再重建已有 client artifact。此修正先验证仓库，不修改活动安装体、不重装或重启 Desktop；真实 E 根会话验收仍独立待办。

### 11-24 真实 E 根会话工具缺席／首轮组装时序修正（进行中）

用户按要求在 GUI 的真实 E 根工作区新建会话，返回“无工具：本会话实际可见工具中没有 PHEditorPortal，无法获取原始工程路径、project_id、editor_pid、instance_id 和协议版本”。未取得工具调用或在线身份，此证据与此前子会话工具缺席一致。

实际 Host `@deepseek-ai/dsh-system-prompt/lib/index.js:356–398` 先同步采集／detached schemas 和 sections，395 生成 assembly.tools，398 才调用 assemble waterfall；router 的 prepend ensure 位于该 waterfall，首次 publish 新工具不会回填本轮 assembly。实际 loop `:902–925` 先 assemble 再 pre-step，`:1053–1078` 只刷新 runtime contexts 并直接使用原 assembly.tools。此前生产 fixture 在 assemble 之前手动 ensure，遗漏冷启动入口；源码时序已证明，但不冒称已读取具体 GUI 会话的 runtime 请求。

先修改既有生产 fixture：首次通过真实 SystemPrompt.assemble（含同 owner 并发）触发 acquire，移除前置手动 ensure，要求首轮工具、schema、instructions 和实际 raw callback 都完整且隔离；用未修复 router 跑红后再实施修复。实现范围限既有 router／生产 fixture／wrapper／验收文档，不改 Host 核心，不在模型上下文挂全局工具，不走 preset／GUI tab／mutable cwd 路由。修复须让 Host 在验证后重新采集 authoritative scoped providers，保留原 agent／scope／signal、knownNames／toolOrder／detached schemas 及 native／PTC presentation；拒绝手工拼接 MCP schemas 绕过可见性限制，防止重入无限递归、重复初始化或下游 waterfall 重复执行。额外覆盖取消、旧配置刷新、冷启动失败及无 binding 仍零连接；真实 GUI 复验仍需重新部署后独立进行，不能将 fixture 当在线通过。

细化时序边界：ready record 必须等待 owner.pending 的整个 publication；仅比较 hook 进入时的 view 会漏掉“工具采集时 publication 未完成，但上游异步 middleware 返回时 view 已相同”的窗口。使用不贡献任何 schema 的 Host tools provider，把本次同步采集时的 owner view／pending 存入 WeakMap（key 为原 assembly context），hook 在 acquire 完成后比较该快照；只有 publication 变化或采集时 pending 才作一次受 Symbol 保护的原 scope 重采。无 binding／稳定 ready 不额外重采；重采不会重复下游 middleware，可能重复 upstream middleware／providers，这是当前 Host 无 awaitable preparation seam 的明确限制。router 不修改 complete sections／runtime suppressors；不把本实现宣传为通用无副作用 hook。

### 11-24 20:55 首轮工具快照修复回归（仓库已通过，活动安装体待更新）

未修复 router 的生产冷入口测试在原首轮 assertion 返回 `[]`，缺失应有 A 的两个工具，exit 1；并发 publication 测试以 setImmediate 让第二 acquire 充分推进后，证实 ready record 会提前绕过 pending publication，exit 1。此前仅 Promise 微任务等待的 race 测试并未有效触达该窗口，已修正，并用 pending promise 集合／allSettled 防止清理产生未处理 rejection。

既有 router 增加 `!owner.pending` ready 快路条件，并由不贡献工具的 Host provider 记录原 context 的 publication view／pending；assemble waterfall acquire 后按快照变化用私有 Symbol 保护重采，未手拼 schemas，未修改 Host、活动 profile 或 preset 全局目录。生产 fixture 移除手动 ensure 冷启动，覆盖首轮同 owner 并发、上游 await 跨 publication 竞态、原 scope／signal、下游只运行一次、Host detached schema 与 Agent.buildRequest 冻结请求工具、无 binding 零 spawn、稳定 owner 不重建、预取消不退役、旧 revision 重采及越界无工具／instructions。还覆盖冷发布 PTC 模式仍仅呈现 run_code、complete prompt 保持唯一、required context（含 Host working-directory:current）保留、optional context 受原 suppression 约束、冷 publish legacy conflict 清空作用域。

验证：全部 workspace MCP Node 回归 81 pass／0 fail／0 skip（5.37 秒，含 migration wrapper／27 inner tests）；随后扩展 presentation fixture 单测通过（2.13 秒），实际 Electron 44.7.0／Node 24.21.0，10 项生产检查、10 个 fixture connections、完整 8 次 fake 业务 wire，全部 fixture PID 已退出，无 LLM／PTC 程序／真实 UE 调用。PowerShell 5.1 合成 installer 35／bootstrap 40 均通过；其故意失败场景的 warning 为测试输入，并非实际安装失败。client artifact 已重建 29,035 字节；git diff --check 通过（未跟踪新增文件不包含在 git diff 中，语法与行为由各测试覆盖）。增加 presentation 时曾错误要求 required contexts 只含 fixture 一项，实际还包含 Host 必需 working-directory:current；已按 Host 契约修正 fixture 期望，不修改 Host 行为。

最终重新跑完整 6 个 Node test 文件：81 pass／0 fail／0 skip（5.76 秒），含新增 10 项生产检查／10 connections；diff --check 再次通过。20:56 前的只读检查见 Desktop 仍在运行，安装 router 仍是原 waterfall 直接 ensure（177–180），未部署修复。仓库 router SHA256 `247a735903a1deeb73754c81824ccf49819c3a7ab493f21c9f4714a77de0b520`、client `4e86dd4b3fa469643cb65ce0d4a9bd88659b26df26dbf49912dae6b1385aa82d`；安装 router `82e4d72fe99f57ce76f8387757ecca8005c83c5f3871357d95d3ae1a68a24d6b`、client `880b73e3485aeaabdba2fd7962350962db16cf007c5d9f0c3dfe5fbc57a5f0d5`。未运行实际安装脚本、未写活动 settings／patch；不得只刷新浏览器宣称运行期已更新。

这些证明限定于私有 in-memory WorkspaceRegistry／fake SDK server 的 actual Host 组装与冻结请求构建，不等于发送真实 LLM 请求或活动 GUI 通过。重采可能使 upstream middleware／providers 执行两次，router 不动态改变 complete sections／runtime suppressors；不是通用零副作用 preparation seam。活动安装体仍是上一版；下一步须按原 stopped-Desktop 定向安装流程更新后，由用户手动重开，在真实 E 根会话只读检查 scoped 工具与当时 live identity，再分时验收 D，完成 GUI CAS 冲突与经确认的绑定删除恢复。

独立只读复核新增一项具体待修边界：Symbol guarded 内层在上游第二次 await 后直接 next，跳过 signal／publication 复核；若此时配置撤销或 owner dispose，克隆的旧目录可能仍返回，旧 callback 则仍拒绝执行。先在既有 fixture 增加“内层上游暂停→abort／dispose→释放”的红测，再给 guarded／稳定分支的下游执行前后增加 signal 与 provider-time publication token 一致性检查，变化直接拒绝 assembly，禁止重试或无限重采。此前 81 pass 不覆盖此窗口；本阶段完成前不部署。

最终失效闸门已按红→绿完成：新 production fixture 在原 guarded 分支报告 `Missing expected rejection`（exit 1），确认取消窗口不是仅理论推断。router 在 guarded 内层用 provider 捕获的 owner identity／epoch／revision／view，在外层稳定分支用 ensure 后的新 token，对 next 前后均校验 signal／publication；首次无 binding 会合法新建 dormant owner，故不能拿旧 provider owner／epoch误拒绝该稳定分支。发生变化直接抛 WORKSPACE_MCP_ROUTE_CHANGED，不 ensure、不重采、不重放。fixture 增加 guarded upstream／downstream 两个 await 边界 × caller cancel／owner dispose／配置持久更新，共六个确定 gate；断言 upstream visits、下游 0／1 次、精确连接差值无重采，并覆盖首次无 binding 单次 assemble／零 spawn。

最后重建 client 并跑完整测试：81 pass／0 fail／0 skip，5.05 秒；实际 Host production 11 项检查、16 fixture connections、8 次 fake wire、全部 PID 退出；diff --check 通过。router 最终 SHA256 `f5112c615545f162186a79b6f3c03dd3d4c916e6e1bd7edfef3c9e6ef336613b`，client hash 同上。PTC 断言由实际 Host ToolRuntime／SystemPrompt 执行，但 provider 是继承实际 PtcRuntime 的 presentation-only fixture（run 抛错），不是安装 NodePtcRuntime 的执行／sandbox 验收，未执行任何 PTC 程序。此限制必须保留；真正活动 GUI 仍未更新／未通过。独立只读 delta 复核确认最终 router hash、guarded 前后闸门及 post-ensure dormant token，未发现原盲区或首次无 binding 误拒绝残留；运行结果引用父工具输出，复核者未重跑、不冒称直接观测 GUI。

### 11-25 12:04 修复版本定向更新／手动重开（已核验，live 待验收）

用户先于 12:00 报告 SUCCESS／已重开；当时只读核验安装 router／client 仍是旧 hash，当前 profile 只有 11-24 16:52 回执，因此没有把该报告当作修复加载通过，也未自动重装。随后用户再次报告 SUCCESS／已重开，新 GUI URL 为 `http://127.0.0.1:2407`；只读实际安装 router 177–210 已包含 WeakMap／Symbol／最终闸门，router SHA256 `f5112c615545f162186a79b6f3c03dd3d4c916e6e1bd7edfef3c9e6ef336613b`、client `4e86dd4b3fa469643cb65ce0d4a9bd88659b26df26dbf49912dae6b1385aa82d` 均与仓库相等。

新回执 `C:\Users\reynoldchen\.dsh\profiles\desktop\oolong-backups\20261125-120220-d6e146417e714ef4bad6fbd3a4cd9b1e\outcome.json` 为 offline-complete-gui-live-pending，completedUtc `2026-11-25T04:03:36.3202861Z`，installedActivation passed-private-snapshot，legacy already-disabled／binding not-created，migrationBackup null；本次 beforeHash＝afterHash＝当前 patch SHA256 `8ba31a830d81b490397a1da03811059dd478fa4cbc51bb276617d354b2a842f8`。此 patch 与昨日前次 receipt 不同，不推断其间差异原因；本次安装自身未改变 patch 的 hash。Desktop 当前主进程创建 12:03:48，晚于新回执；settings 总 revision 仍为 4，D revision 2／E revision 4，均 enabled strict／phep，未创建或重写绑定。

现场只读进程核验当前 E UnrealEditor PID 48560（11:43:00 创建），其命令包含精确 `E:\ProjectH_MS\ProjectH.uproject`，不含 D 项；未代启动／停止任何 Editor。安装／重开证据已闭合，但不等于真实会话 scoped 工具／live identity：下一步分别核验新 E 初始 cwd 子会话及用户 GUI E 根会话，严格仅目录／发现／describe／bridge_ping，不用独立 adapter ping 替代、不调用 UE 业务写。

### 重开后的可执行 GUI 验收顺序（进行中）

用户在交接确认中选择“尚未执行，准备退出后运行”。随后只读复查仍见 Desktop 存活、活动 profile 的 `@local/dsh-workspace-mcp/package.json` 不存在；没有擅自安装。以下是安装 SUCCESS／用户手动重开后才执行的验收，不是已通过证据：

1. 核对脚本 `outcome.json` 状态及包版本、实际禁用的精确 legacy 行；访问原 Desktop GUI 的设置页，应出现“工作区 MCP”。新建页只能选择 Host 已登记工作区；没有真实 D／E 项时先在 Host 打开它们，不离线伪造 registry id。初始无绑定时应休眠，无旧全局 PHEP 目录；读取／刷新设置不得主动 spawn gateway。
2. 在 owner 设置页分别选择真实 `D:\ProjectH`、`E:\ProjectH_MS` 工作区。两边服务器名都是 `PHEditorPortal`；command 使用各自工程下 `Plugins\PHEditorPortal\Tools\StartPHEditorPortalMCP.bat`，cwd 使用所选工程根，args 为 `[]`，严格验证、PHEP 校验器、启用。projectFile 使用各自工程实际 canonical `ProjectH.uproject`。只点“保存配置”；应显示“配置已保存；未主动连接服务器”，不编辑／读取 env。保存后刷新页面并重开设置，分别核对选中 workspace／command／cwd；运行期需要完整 Desktop 重开再验证持久化时仍由用户手动操作。
3. 在两个浏览器窗口读取相同 revision，一边保存后另一边用旧 draft 保存应明确冲突；“刷新状态”保留 draft／旧修订号，“放弃草稿并载入最新配置”才恢复最新版本。删除／重新保存指定 workspace 配置后只改变该 workspace，无连接主动启动。现场执行前确认要测试的绑定，最终恢复用户所需 D／E 配置，不能把同服务器名误当成全局键。
4. 使用各自不可变 cwd 的实际会话，仅列目录／发现／describe／bridge_ping；核对 scoped tools／resources／instructions 不泄漏另一个工程，resource URI 是当前 generation。E 若仍在线应匹配当时现场 projectId／PID／instance；D 未在线只能验收失败关闭，不得回退 E。用户手动启动正确 D Editor 后才复查 D 真实 identity，不能为了让验收通过调用 lifecycle。实例变化后的 pinned 校验必须拒绝旧结果，不能把先前 PID／instance 当永久常量。
5. 区分三类证据：原 GUI 视觉／交互与真实 owner RPC、实际 profile 持久化、真实会话双工程 identity。任何一类未取得就保留未完成状态；不把生产 fixture、离线 SUCCESS 或独立 adapter ping 代替它们。

当前仍缺：真实 GUI 冲突／指定绑定删除恢复交互，以及真实 D／E 根会话 scoped 路由和 live 身份通过。实际离线安装／精确禁用与手动重开、原 GUI 可见、真实 owner 保存与双绑定启用／落盘、用户刷新保留确认已核对。最新子代理的不可变身份不属于 E，不能用它判定 E 根会话工具暴露失败；原方案跨工程 cwd 委派还存在下述 Host API 差异，未算完成。

### 11-25 12:10 子代理 header／执行 cwd 分离：已定位证据边界

最新实际委派 child `95908bdf-2851-4b20-a406-6c022f7c50f6` 请求 cwd 为 `E:\ProjectH_MS`，其 working_directory 工具也返回 E；但[实际持久化身份:4–9](<C:/Users/reynoldchen/.dsh/storages/session_projcache/sessions/95908bdf-2851-4b20-a406-6c022f7c50f6.json#L4-L9>) 明确记录 cwd 为 `D:\MyProjects\OolongDSH`。其可用目录没有 PHEP 工具，没有调用任何 MCP，不存在可引用的实时 projectId／Editor PID／instance 或路由错误码。不能把工具返回的执行 cwd 当作 immutable Session header，也不改写该缓存。

实际安装 Host 的调用链已只读核对：

- [childSessionMeta:333–356](<C:/Users/reynoldchen/AppData/Local/Programs/DeepSeek%20Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-subagent/lib/index.js#L333-L356>) 明确把 `parent.session.header.cwd` 作为子 Session 的 meta.cwd；设计注释称之为父 workspace。`startLocal` 的 [materialize 参数:1438–1450](<C:/Users/reynoldchen/AppData/Local/Programs/DeepSeek%20Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-subagent/lib/index.js#L1438-L1450>) 分别传执行 cwd 和该 meta。
- [materializeTracked:1794–1823](<C:/Users/reynoldchen/AppData/Local/Programs/DeepSeek%20Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-subagent/lib/index.js#L1794-L1823>) 将 meta 传给 `agents.create`，而 setup 使用 `workingDirectory.set(child, create.cwd)`；[Agent factory:1893–1909](<C:/Users/reynoldchen/AppData/Local/Programs/DeepSeek%20Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js#L1893-L1909>) 先从 options.meta prepare Session，然后才 setup／publish。本地委派在此处保留父 header；不能未经核验假定改用 fork 就能取得跨工程 header。
- [生产 caller:8–17](<../bundles/workspace-mcp/lib/caller.js#L8-L17>) 从不可变 header 定位真正登记的 Workspace，然后检查执行 cwd 是否包含于该根。上述 child 因 cwd 在 E 而稳定根在 OolongDSH，按当前实现应失败关闭，不借用 E；这与实际空工具目录一致，但本轮没有 live owner 错误码，所以只称“与拒绝路径一致”，不冒称直接观察了 OUTSIDE_WORKSPACE。

原[方案:214](<11-工作区MCP路由与工程隔离开发方案.md#L214>)及[子代理验收项:339](<11-工作区MCP路由与工程隔离开发方案.md#L339>) 的“显式其他 cwd 即重新绑定”不能由当前 Host 的 cwd 委派参数实现。安全兼容行为是：继承父不可变 workspace，工程内 cwd 正常路由，跨根 cwd 拒绝；真正跨工程须由 Host 创建／登记带该工程不可变身份的会话。若仍要求在同一父会话用 cwd 参数自动跨工程委派，需要单独设计 Host owner 授权的新会话创建 API，当前插件范围没有修改 Host 核心的授权。没有静默把这个原验收项改成通过。

[阶段 A 原型](<12-工作区MCP阶段A接口核验.md#L91>)和[生产 fixture:56–58](<../scripts/run-workspace-mcp-production.mjs#L56-L58>) 的 B-workspace child 是显式通过 `agents.create({meta:{cwd:B}})` 建立的真实 B header，能证明独立 owner／作用域，不证明普通 `subagent({cwd:B})` 自动拥有 B 工作区。[生产 cwd 拒绝检查:134–143](<../scripts/run-workspace-mcp-production.mjs#L134-L143>) 已覆盖 header A／执行 cwd B 的无工具、无重绑及旧 generation 失效；本阶段无源码修改，未把旧 fixture 重新标成 live 验收。

当时下一项有效现场证据必须来自真正 E 根会话。已只读确认一个登记的 E 根会话[持久化身份:4–9](<C:/Users/reynoldchen/.dsh/storages/session_projcache/sessions/session-6663665a-f9d2-409d-8022-3b7349836c8b.json#L4-L9>) 为 E；这只是身份元数据，不是该会话的当前模型工具／ping 结果。本会话无其执行上下文、DOM 或 owner RPC 权限入口，不能通过 shell／独立 adapter、改当前 cwd 或再次创建同类 child 代替真实 GUI 验收。E 在线时先做受控只读 discovery／describe／bridge_ping，之后仅由用户顺序切换 Editor 验收 D；配置删除／恢复仍须先确认指定绑定。

### 11-25 15:29 E 根会话实时成功回传／安全边界确认

用户在 E 根会话执行所给只读验收指令后回传：本次实际 discovery → describe → bridge_ping 成功，capability 参数 `{}`；未创建子代理、改 cwd、改配置或执行其他 UE 操作。本会话没有代发该 MCP 调用，故证据类型明确为“用户回传真实 GUI 根会话结果”，不是本会话独立 wire 观测。回传时刻为 15:29，原 MCP 精确执行时间未提供，不伪造。

回传关键字段：project_file `E:/ProjectH_MS/ProjectH.uproject`、project_dir `E:/ProjectH_MS/`、project_id `de70c93adce81c52d18221a22fc554bce1da0224`、editor_pid `48560`、instance_id `050396804814b17873bd9594a3bf0c9c`、protocol_version（外层及 result）`v1`、bridge_identity_version `1`、server `PHEditorPortal`、bridge_state.readiness `ready`、request_id `5a3e98980c544d7990bdbd6c8f7cb0ab`、ok `true`／capability `bridge_ping`。describe_tool.schema_hash `d746974fa9afd5e9`；input_schema 为空 object、required []、additionalProperties false；output_schema 明确为 null。projectId／editorPid 同名字段缺失，实际 snake_case 字段已返回；ping 没有 schema 字段，schema 来自本次 describe，不混淆来源。

随后本会话只读 Get-CimInstance 仍仅见 E Editor PID 48560，创建 11:43:00，命令包含精确 E 工程；与回传 PID 相符，不把进程命令当作 instance 或完整 MCP 证明。settings 仍总 revision 4，D／E 均 enabled strict／phep，未写入。已知旧 E 根会话缓存及当前 sessions 路径按精确 request_id 搜索未匹配；没有把旧缓存当成此次结果的原始记录，也不能据此否定用户回传。尚未取得此次完整 scoped tools／resources／instructions 目录，E 身份成功不等于目录隔离全量通过。

用户同时明确选择“按当前 Host 安全边界验收”：工程内子代理正常路由、跨工程 cwd 拒绝、不同工程使用真正工作区根会话。已据此更新[方案:214](<11-工作区MCP路由与工程隔离开发方案.md#L214>)和[验收矩阵:339](<11-工作区MCP路由与工程隔离开发方案.md#L339>)，不修改 Host 核心，也不把可变 cwd 当授权。原 12:10 的不兼容发现保留为历史说明，该原方案差异已获用户确认，不再当作待授权的新 Host 特性。

原拟下一现场顺序为 E 在线时验证 D 离线拒绝，再由用户顺序切换到 D；15:57 用户明确要求“暂时先不验收D，等后面启动了再测”。按该最新指令暂缓所有 D 现场探针，不代启动／停止任何 Editor，不再要求现在做 D 离线检查，也不标成通过。后续用户手动切换并确认 D 已启动后才继续 D 正向及另一工程不回退验收。GUI 两窗口 CAS 冲突与确认后的指定绑定删除恢复不需要同时开启 Editor，仍可独立推进；E 完整 scoped 目录未回传仍待补证。当前不标记整体交付完成。
