# 工作区 MCP 路由与工程隔离开发方案

- 日期：2026-11-20（Asia/Shanghai）。
- 状态：方案交接，未实施、未安装、未做运行时隔离验证。
- 用户已确认：通用工作区路由 + PHEditorPortal 专用身份校验器；本轮仅新增本文，跳过 `.agent` 账本及自动 Git 提交／推送。
- 开发仓库：OolongDSH。实现时应在该仓库工作区继续，先核验实际 Desktop API 与现有改动；本文不是直接执行安装或修改 UE 工程的授权。

## 1. 要解决的问题

同一个 Desktop 同时使用多个会话、预设或子代理，工作区可能分别为 `D:\ProjectH`、`E:\ProjectH_MS`，也可能是非 UE 仓库。希望模型使用同一个逻辑 MCP 名称时，由系统选择**调用者工作区对应的服务与工程**，而不是靠模型从两套全局工具中选对一套。

这里的“隔离”首先是路由正确性：D 工作区不能因误选工具而调用 E 工程的 MCP。它不是完整的操作系统沙箱，也不承诺普通文件工具或任意 MCP 服务只能读取工作区内的文件。

### 1.1 已发现的错误路径

```text
D 工作区会话 → 全局 E-bound MCP → E 工程 Editor
```

即使 Gateway 检查成功，仍可能操作错误工作区：Gateway 比较的是自己的配置目标与 Editor，不知道 DSH 调用者来自 D 工作区。给 D／E 注册不同 `serverName` 仅分开命名，不构成权限边界。

### 1.2 推荐路径

```mermaid
flowchart LR
  A[调用会话或子代理] --> B[可信调用上下文与工作区快照]
  B --> C[通用路由与授权配置]
  C --> D[该调用者拥有的连接 generation]
  D --> E[项目类型身份校验器]
  E -->|匹配| F[调用已绑定 MCP]
  E -->|缺失或不匹配| G[拒绝 不回退]
```

通用层不认识 `.uproject`、UE 端口或 `bridge_ping`；PHEditorPortal 校验器负责这些工程语义。

## 2. 首版范围与不做的事

| 方面 | 首版范围 |
|---|---|
| 服务 | 可配置多个逻辑 MCP；PHEditorPortal 为首个身份校验器，不把核心做成 UE 专用插件 |
| 传输 | 首先交付 stdio；配置结构保留传输区分，Streamable HTTP 在独立阶段验证后才宣称支持 |
| 路由来源 | 每次从真实调用 agent／session 取工作区，不用 GUI 当前标签、Host 全局 cwd 或模型参数决定目标 |
| 连接 | 首版按调用者隔离；不默认跨会话／跨子代理共享有状态连接 |
| 工具 | 保留稳定逻辑名称，例如 `mcp__PHEditorPortal__...`；业务调用前必经路由检查 |
| 其他入口 | resources、templates、instructions 与工具目录必须一起受隔离约束，不能只保护 `tools/call` |
| 配置 | 机器本地、按工作区保存；仓库配置最多作为待确认建议，不自动执行仓库提供的命令 |
| GUI | 先只读绑定状态／诊断和最小配置能力；不把路由设计扩展成完整 MCP 管理平台 |

本轮／首版不做：双全局注册作为隔离方案、自动修改项目插件、UBT 编译、自动启动／重启 Editor、PIE 操作、在进程内给现有 Gateway 热切工程、任意模板表达式、自动搜盘找服务、自动跨工作区 fallback、自动重放写请求。

“没有专用校验器的通用 MCP”只能标为**已选定启动配置，未验证远端目标身份**；不得显示为已验证工程隔离。需要严格目标验证的 binding 缺少校验器时拒绝业务调用。

## 3. 已核实的依据与尚未核实的接口

### 3.1 OolongDSH 现有集成方式

- [仓库 README:59–71](<../README.md#L59-L71>)：本地 bundles、standard／UE scope 共享 Host 服务、本机工作区设置；不修改官方安装体。
- [统一安装列表](<../scripts/bundles.json>)：当前三个 bundle。新增独立路由包时必须更新打包／预检链，而不是只把目录放进去。
- [glob 调用入口:174–194](<../bundles/search-index/lib/glob.js#L174-L194>)：已有工具从 `exec.agent` 调用 `ctx.workingDirectory.ensure(exec.agent, exec.signal)`。
- [根路径工具:4–12](<../bundles/search-index/lib/root-policy.js#L4-L12>)：现有 normalize／Windows key 只是路径语法归一，不能据此宣称完成 realpath、junction 或实体身份检查。
- [设置 RPC:28–45](<../bundles/search-index/lib/settings-api.js#L28-L45>)：可参考本机存储与 owner 限制的结构；其缺少 principal 时的行为不能未经验证照搬到执行命令配置接口。
- [真实 Loader 测试:13–45](<../tests/runtime.test.mjs#L13-L45>)：fixture profile + 实际 Desktop Electron + app.asar，证明注册／激活而非只做 schema smoke。

路由可参考上述工作区入口，但**不能照搬现有搜索工具在无 `exec.agent` 时 fallback 到 `process.cwd()` 的行为**。MCP 路由缺少可信调用者时应拒绝。

### 3.2 当前安装体提取快照

以下为本机临时提取源码，不是 OolongDSH 中可直接维护的模块；临时文件可能消失，开发时须从实际安装体重新提取，并记录 Desktop／包版本与文件 hash。

| 观察位置 | 已核实内容 | 对设计的约束 |
|---|---|---|
| [MCP transport:26–46](<C:/Users/reynoldchen/AppData/Local/Temp/dsh-mcp-client/index.js#L26-L46>) | 静态 config 构造 stdio；scrubbed 父环境 + 显式 env | 单改 cwd 不等于按会话动态重绑；项目相关继承环境也要治理 |
| [MCP 工具同步:126–155](<C:/Users/reynoldchen/AppData/Local/Temp/dsh-mcp-client/index.js#L126-L155>) | execute closure 使用该连接的 `client.callTool` | 已查看的调用入口没有调用者工作区检查 |
| [MCP 内容适配器:179–236](<C:/Users/reynoldchen/AppData/Local/Temp/dsh-mcp-client/index.js#L179-L236>)、[导出:836](<C:/Users/reynoldchen/AppData/Local/Temp/dsh-mcp-client/index.js#L836>) | 导出 `createMcpToolDefinition`，其中 `options.call(argsObj, exec)` 可接收执行上下文 | 有希望复用 schema／输出／图像适配，不必先复制整个客户端；不是已经验证的完整连接扩展 API |
| [MCP 资源与 instructions:732–743](<C:/Users/reynoldchen/AppData/Local/Temp/dsh-mcp-client/index.js#L732-L743>)、[resources request:685–699](<C:/Users/reynoldchen/AppData/Local/Temp/dsh-mcp-client/index.js#L685-L699>) | 连接拥有 resources 和服务器说明；资源请求有 exec | 除工具调用外也必须重做／接入路由边界 |
| [MCP 配置与激活:781–833](<C:/Users/reynoldchen/AppData/Local/Temp/dsh-mcp-client/index.js#L781-L833>) | 每个插件实例启动一条连接，配置无 workspace routing 字段 | 不能把 `!!js` 解释为每次调用都会重新启动正确连接 |
| [preset activate:495–515](<C:/Users/reynoldchen/AppData/Local/Temp/asar/dsh-agent-preset-registry/index.js#L495-L515>)、[bind／composeFrom:650–711](<C:/Users/reynoldchen/AppData/Local/Temp/asar/dsh-agent-preset-registry/index.js#L650-L711>) | registry-owned generation 有 users，多个 agent 可关联该 generation，子代理继承版本 | 放入 preset 不自动意味着每会话独立 MCP 进程或独立工具目录 |

### 3.3 PHEditorPortal 已核实行为

- [稳定 BAT:6–9](<D:/ProjectH/Plugins/PHEditorPortal/Tools/StartPHEditorPortalMCP.bat#L6-L9>) 从自身位置求插件根；[BAT:65–70](<D:/ProjectH/Plugins/PHEditorPortal/Tools/StartPHEditorPortalMCP.bat#L65-L70>) 向 Gateway 传入该根。把 E 的 BAT 配上 D 的 cwd，不会把插件根变成 D。
- [Gateway 参数:436–438](<D:/ProjectH/Plugins/PHEditorPortal/Tools/MCPGateway/PHEPMCPGateway.cs#L436-L438>)：工程来源优先级是 `--project-file` → `PH_EDITOR_PORTAL_PROJECT_FILE` → `PH_EDITOR_PROJECT_FILE` → 插件根祖先唯一工程；[发现:492–517](<D:/ProjectH/Plugins/PHEditorPortal/Tools/MCPGateway/PHEPMCPGateway.cs#L492-L517>) 对多工程报歧义。
- [身份发现:2992–3064](<D:/ProjectH/Plugins/PHEditorPortal/Tools/MCPGateway/PHEPMCPGateway.cs#L2992-L3064>)：Gateway 核对 `_options.ProjectFile` 与 `bridge_ping.project_file`，可报工程／实例歧义；缓存绑定存在。
- [写保护:2904–2921](<D:/ProjectH/Plugins/PHEditorPortal/Tools/MCPGateway/PHEPMCPGateway.cs#L2904-L2921>)：写请求要求 instance guard，带 project／instance header。[身份算法:3158–3161](<D:/ProjectH/Plugins/PHEditorPortal/Tools/MCPGateway/PHEPMCPGateway.cs#L3158-L3161>) 是绝对路径、正斜杠、小写后的 SHA-1，不是 realpath，也不是安全认证。
- [当前用户 patch:680–692](<C:/Users/reynoldchen/.dsh/profiles/desktop/cordis.patch.yml#L680-L692>) 固定注册 E 工程 BAT 与 cwd。这证明配置文本的绑定方向；本轮没有验证存活 MCP 进程／Editor 身份，也没有修改该配置。

当前只能证明上述源码行为；尚未证明本机真实双会话、子代理、workspace change、HMR 下的端到端路由隔离。

## 4. 模块与复用选择

拟新增独立 bundle `@local/dsh-workspace-mcp`，建议放入 `bundles/workspace-mcp/`。这是后续实施方向，不是本轮批准新增实现文件的清单；开工前再确认具体路径。

```text
Host-plane
  WorkspaceMcpSettings     机器设置、revision、可信配置读取
  WorkspaceMcpRouter       调用者快照、binding、授权与失效
  ConnectionOwner          会话／agent 连接生命周期、generation、资源限制
  IdentityValidatorRegistry  注册专用校验器

调用 scope
  工具代理／目录视图 + resources 代理 + scoped instructions

传输与适配
  stdio adapter → MCP SDK
  phep validator → 工程解析、身份探测、参数边界
```

依赖单向：通用 router 调用注册的 validator；通用核心不 import UE 工程路径或 Gateway 实现。

### 4.1 阶段 A 的实现选择门槛

优先验证：本地插件 + MCP SDK 管理连接，复用现有 `createMcpToolDefinition` 内容适配器及宿主生命周期服务。通过可公开支持的接口完成调用路由，不改安装体。

不能直接把原 `mcp-client.apply()` 挂载到共享 preset 后，假设工具闭包会自动按调用者换连接；该入口会直接注册自己的连接工具。也不建议长期拦截内部 `ctx.tools.register` 或从临时 index 文件 import 非导出内部函数。

若动态工具目录、resources、instructions 或作用域生命周期没有可支持的扩展点，先列出最小上游／本地 fork 改动并重新确认；不得为了“零核心改动”退化成共享全局目录／共享固定连接。**是否完全不改客户端／核心，阶段 A 才能确定。**

## 5. 工作区、配置与授权

### 5.1 两类位置不能混为一谈

需要区分：会话选择的稳定 workspace 身份，以及 `working_directory cd` 后的当前执行目录。原型须核验 `workingDirectory.ensure`、session header／workspace registry 的真实语义，而不是从字段名猜测。

推荐规则：路由由稳定 workspace 决定；同工程内 cd 不改变工程。若当前宿主只有“当前目录”，则在经 owner 配置认可的 workspace 内按路径分段选择最具体绑定，移动到其他绑定根／根外时触发失效或拒绝。不得静默爬升到任意父目录或使用索引的 `extraRoots` 推导 MCP 权限。

每次调用捕获不可变快照：可信 session／agent 身份、workspace 实体键、当前目录、binding ID、配置 revision、route epoch。`exec.agent` 不存在、workspace 无法确认或没有 binding 时，返回明确错误，不回退 Host cwd。

Windows 路径做绝对化、分隔符归一、分段包含判断和 realpath；考虑盘根、UNC、大小写、junction／符号链接。显示路径与实体键分开保存。不同 workspace 不因相同仓库名、同一个远端 Git 或同名 `.uproject` 合并。路径不存在／realpath 失败时拒绝，不能用字符串相似度猜目标。

### 5.2 最小配置形态（建议，非现有 API）

```json
{
  "schemaVersion": 1,
  "revision": 1,
  "bindings": [{
    "id": "projecth-d-phep",
    "workspace": "D:\\ProjectH",
    "serverName": "PHEditorPortal",
    "transport": {
      "kind": "stdio",
      "command": "D:\\ProjectH\\Plugins\\PHEditorPortal\\Tools\\StartPHEditorPortalMCP.bat",
      "args": [],
      "cwd": "D:\\ProjectH",
      "env": {
        "PH_EDITOR_PORTAL_MCP_LAUNCH": "1",
        "PH_EDITOR_PORTAL_MODE": "gateway",
        "PH_EDITOR_PORTAL_PROJECT_FILE": "D:\\ProjectH\\<实际工程名>.uproject"
      }
    },
    "validator": {
      "id": "phep",
      "projectFile": "D:\\ProjectH\\<实际工程名>.uproject",
      "requireTargetIdentity": true
    }
  }]
}
```

示例中的工程名必须由该工作区实际文件或用户显式选择确定，不能直接复制占位符。上例不证明任何 E 工作区启动文件存在；E 绑定应单独检查。

建议设置保存到 `$DSH_HOME/storages/workspace-mcp/settings.json`，采用原子写入与 expectedRevision；这是拟议路径，不是已创建文件。机器路径与凭据不提交仓库；HTTP 凭据若后续支持，应使用宿主凭据引用，不放模型提示、日志或项目 JSON。

配置边界：

1. 同一个 `(workspaceKey, serverName)` 只能有一个有效 binding；重复／歧义即报错。
2. 仅 deployment owner 的可信请求可修改启动命令；无 principal 的调用须验证为宿主可信内部路径，否则拒绝。会话模型不能通过工具传入任意 command／projectFile 改绑。
3. 显式配置优先。可提供“识别当前工作区插件”建议，但用户确认前不启动仓库中的 BAT 或其他代码。
4. 首版不提供跨 workspace 继承／默认 fallback；未配置工作区显示 unavailable。
5. 本地对应插件 BAT 为推荐方案。共享外部 BAT + 显式 projectFile 仅是后续经批准的特殊配置，不能当作隔离机制，也可能存在插件／catalog 版本不一致。
6. 配置 env 不能受父进程中陈旧的 project／port／engine 变量覆盖或补齐。传输层应支持删除特定继承变量；PHEP adapter 生成受控最终环境，显式目标优先，冲突配置在启动前拒绝。

## 6. 调用与连接生命周期

### 6.1 最小调度协议（伪代码）

```text
dispatch(rawOperation, args, exec):
  caller = resolveTrustedCaller(exec)                 // 无 caller 不 fallback
  route = captureAuthorizedRoute(caller)             // 不可变快照与 epoch
  lease = acquireOwnedGeneration(caller, route)
  validateCatalogAndIdentity(lease, route)
  validateOperationAndTargetArguments(rawOperation, args, route)
  assertRouteStillCurrent(caller, route)              // 发送前再检查
  markDispatchAndSendOnPinnedGeneration(lease)        // 不换目标、不重放
  result = await upstream
  deliverOnlyToOriginInvocation(result, route)        // 不把旧结果注入新 workspace
  finally releaseLease(lease)
```

身份探测与业务发送必须使用同一 pinned generation；通用层不应在两步间把连接指针替换成另一个工程。校验失败后清理 lease，不发布未经验证的工程内容。

### 6.2 首版连接所有权

建议 key：`ownerSession + ownerAgent + workspaceKey + bindingId + configRevision`，每次新连接另有递增 generation。可信身份 ID 从运行时取，不能由模型填。

同一 owner／binding 的并发首次 acquire 使用 single-flight，避免重复拉起 BAT。设置连接数量上限、空闲回收和关闭超时；超限时拒绝／排队，不借用其他 owner 的连接。跨会话共享进程只在证明 server 无状态或有独立 session 隔离后另行设计。

PHEP Gateway 可能串行请求；默认不为了吞吐创建大量并行 Gateway。连接隔离与吞吐调度分开考虑。

### 6.3 切换与竞态

- workspace／binding／revision 改变：增加 route epoch，旧 generation 标记 draining，阻止新 acquire；新调用解析新目标。
- 发送前：检查 epoch。等待连接或探测期间发生切换，旧调用取消或要求在新 workspace 重试，不能自动把旧业务参数发送到新工程。
- 已发送：不能保证撤销，关闭 MCP 进程也不保证 Editor 尚未执行。返回成功、失败或 `result_unknown` 的真实语义；不得显示为“已撤销”。
- 路由切换与 dispatch 标记应在同一 owner 锁／原子协议下排序。已经进入发送阶段的操作视为旧快照调用，不能声称切换按钮形成服务器事务边界。
- 结果只关联原调用上下文；工作区已变时标记旧目标／失效结果，不把它当新目标状态或新的 instructions。
- re-connect：只用原 binding 配置，新 generation 必须重新探测。没有“断线后试另一工程”的策略。
- 重连可恢复连接，不自动重放业务请求。读请求也不默认重放；写／未知副作用请求尤其禁止。
- agent／session 销毁、preset HMR、插件卸载：停止 reconnect timer，撤销目录／资源贡献，等待或有界终止自有连接。不能因某个会话结束关闭其他会话的连接。

### 6.4 子代理与恢复

子代理从自己的不可变 Session header 和真实 WorkspaceRegistry 归属取 workspace，不继承父连接闭包。2026-11-25 用户确认按当前 Host 安全边界验收：实际本地委派保留父 header.cwd，请求 cwd 仅改变执行目录；同工程内 cwd 绑定原目标，跨工程 cwd 拒绝，不自动重绑。真正跨工程使用 Host 创建／登记的独立工作区根会话；不能把 cwd 参数或已有 preset generation 继承当作新工程授权。该调整替代原“显式其他 cwd 即重新解析 binding”要求，现场调用链与证据边界见[验收记录](<13-工作区MCP实现与验收.md#L174>)。

父会话后来切换 workspace，不应未经运行时定义直接改动正在工作的子代理；读取子代理自己的真实 workspace。恢复／fork 后丢弃持久化连接句柄与旧身份证明，重新解析配置、连接、验证。

## 7. 工具目录、资源和提示词隔离

这是与调用路由同等重要的实现门槛，不能留给“模型注意选对”。

### 7.1 工具名称与 schema

保留逻辑 `(serverName, rawName)` 映射，公开名称规范尽量复用宿主规则；rawName 单独保存，不从规范化后的名字反解析。路由后包装工具的调用 callback，而不是让模型选择 D／E 后缀。

优先提供调用 scope 的目录视图，只展示当前 binding 的工具、说明与 schema。若宿主无法按调用 scope 做动态目录，阶段 A 必须说明限制：

- PHEP 可验证是否能用同版本、与工程无关的静态 Gateway contract 注册共同逻辑工具；执行仍逐调用路由。
- 仅在 tools／descriptions／schemas 的规范 fingerprint 完全兼容、且不含其他工程信息时使用共同 contract；不把不同 workspace 的目录做 union。
- 不兼容 binding 暂时 unavailable，报 `CATALOG_MISMATCH`；不能通过偷偷替换共享 preset 的 schema 影响另一会话。
- 通用 MCP 的动态／工程专属目录若无法隔离，不能宣称已支持，需最小宿主扩展后继续。

`tools/list_changed` 只刷新所属 generation；事务式更新，失效／冲突时关闭该 binding 的业务入口，不发布半套工具。工具 `readOnlyHint` 等 metadata 不构成授权依据，未知副作用按保守策略处理。

### 7.2 resources、templates、instructions

`list_mcp_resources`、模板列表与读取也从 caller 走同一 router，不能仍指向旧全局 mcpResources provider。URI／cursor 的所属 generation 必须可追踪；过期或从另一工作区复制的 cursor／工程 URI 应拒绝或重新列举，不把它转发给新目标。

服务器 instructions 只进入正确 scope／generation 的提示词，设置大小上限并保持外部内容的数据性质。断线／切换时清除旧贡献。若提示词接口缺少 scope 参数，先禁用工程专属 instructions，不用共享一份说明替代隔离。

既有 PHEP 的元工具、playbooks、describe_tool 等也属于上游入口，按同一绑定路由。本文不复制任何内置 playbook。

## 8. PHEditorPortal 校验器

### 8.1 工程解析与启动绑定

1. 从已批准的 workspace binding 取得显式 projectFile；可在配置阶段扫描 workspace 根的 `.uproject` 给出建议，零个／多个时要求选择，不递归搜盘。
2. projectFile、插件根、启动命令实体路径与允许 workspace 边界一致；默认拒绝 D binding 指向 E BAT／E 工程。子目录工作区必须由 owner 显式绑定所属工程。
3. 使用目标工程实际稳定 BAT，固定 `PH_EDITOR_PORTAL_MCP_LAUNCH=1`、gateway mode，显式设定 `PH_EDITOR_PORTAL_PROJECT_FILE`；显式 args 中若也有 project 参数必须一致，不能让 args 优先级绕过检查。
4. 清理或验证父环境的 `PH_EDITOR_PROJECT_FILE`、project／port-file／state-root／engine-root 等目标相关配置。不要继承另一个工程的 port 提示。不能假设现有 credential scrub 会删除所有这些非 secret 变量。
5. 通过 MCP `list_tools`／`describe_tool` 获取实际 `bridge_ping` schema，再经已绑定 client 调用；不猜 gateway 的 op／params，不另开无关 Editor。

### 8.2 身份证明

验证三者：**调用者授权 workspace → 期望 projectFile → ping 返回的实际 projectFile**。同时确认 `server`、协议身份字段，以及可用的 project／instance／PID 信息。返回缺字段、解析失败、身份不一致或多实例歧义都拒绝。

不要把 DSH realpath key 与 Gateway SHA-1 直接当同一算法。校验器保留规范实体路径与 Gateway 规范路径／project_id 两种表示，分别核对；alias／junction 的兼容策略需测试。最安全默认是配置与 Editor 使用同一个规范拼写，含糊别名不自动放行。project_id／PID／路径是本地路由证据，不是防恶意服务器伪造的密码学认证。

首次连接／每次 reconnect／binding 改动后必须验证；首版业务调用前再次探测并检查同一 generation。明确额外探测开销，不宣称零延迟。Gateway 的既有 instance header 和串行调用检查应保留，不能用 DSH 层 ping 替换它。

独立 ping 与业务操作之间仍有 TOCTOU：若服务可变目标且无请求级目标 guard，单次 ping 不能提供原子隔离。PHEP 依靠显式固定 Gateway 工程及既有 instance guard 补足这条链；通用 MCP 是否有等价机制由其 validator 声明，不支持时降级状态或拒绝严格模式。

### 8.3 操作参数不能绕过目标

固定连接工程并不限制所有工具参数。`exec_python_*`、反射或文件路径型操作可能显式访问其他工程／宿主路径。

专用校验器对已知 target-bearing 参数核对 binding；明确指向其他 projectFile 的请求拒绝。不能对任意 Python 文本或任意绝对路径做正则“沙箱”，也不能仅靠该方案保证服务端文件访问范围。危险通用脚本工具继续遵循原项目授权／人工确认和服务端权限；需要强文件隔离时另设计 OS／服务端沙箱。

### 8.4 Editor 不在线时

首版严格策略：无匹配 ping 时不执行 Editor 业务，不自动启动、停止或重启 Editor。提示用户先按项目规范手动启动正确工程，再重试。

`start_editor` 等生命周期工具需要在 Editor 尚未在线时工作，不能先要求成功 ping 再宣称全链可用。若后续需要支持，单独审核“只操作固定配置目标”的 bootstrap allowlist、实际参数与生命周期边界，经用户确认后添加；首版不假装这类例外已经完成。状态／诊断是否可安全独立放行同样逐工具验证，不根据名字推测。

## 9. 错误、诊断与保密

| 建议错误 | 处理 |
|---|---|
| `CALLER_UNAVAILABLE` / `WORKSPACE_UNBOUND` | 无可信调用者／无批准 binding；不启动 MCP，不 fallback |
| `BINDING_AMBIGUOUS` / `CONFIG_CONFLICT` | 重复 binding、工程参数冲突；请 owner 修正 |
| `TARGET_IDENTITY_UNAVAILABLE` | 无校验器／ping 失败／Editor 不在线；严格模式拒绝 |
| `TARGET_MISMATCH` / `INSTANCE_AMBIGUOUS` | 错工程／多实例；失效该 generation，不选另一工作区 |
| `CATALOG_MISMATCH` / `SCOPE_UNSUPPORTED` | 工具 contract 不兼容／目录隔离扩展点不足；停止该能力 |
| `ROUTE_CHANGED` / `STALE_RESOURCE` | 切换期间或旧 cursor／URI；新上下文重新发起 |
| `TRANSPORT_FAILED` / `RESULT_UNKNOWN` | 连接失败／已发请求结果不确定；不重放业务 |

只读诊断至少能显示：当前 caller workspace、配置目标、逻辑服务、generation、身份状态、最近失败原因。记录 config revision、route epoch、发送时间、原请求 ID、目标身份摘要与关闭原因，便于追踪误路由。

模型可见诊断不泄露其他工作区的目录／工具／命令／凭据；owner GUI 才能查看绑定列表。env、headers、请求正文默认不记录，hash 指纹不使用可回推 secret 的裸摘要展示。状态用“配置已绑定／远端身份已验证／未验证／不可用”区分，不把已连接等同安全。

## 10. 迁移、安装和回滚

1. 阶段 A／B 在独立 fixture profile 验证，不改活动 Desktop。开发新路由工具前先排查与现有全局 `PHEditorPortal` namespace 冲突。
2. 后续安装经确认后，备份实际 profile manifest、patch、锁文件与设置；记录当前全局行及其他插件状态。
3. 只迁移已识别的旧固定 MCP 行。当前 patch 的 E 配置作为人工迁移依据，不自动凭行号编辑，也不自动删除用户其他 MCP。
4. 原固定全局 PHEP 与新 router 的 PHEP 入口不可同时开放，否则仍可绕过 router。移除／禁用旧贡献后检查实际调用 scope catalog 和 resources 注册。
5. 更新 Oolong 的 bundle 安装列表、源／安装副本真实 Loader 预检与保真测试。不能默认现有“只更新三个依赖”逻辑已经支持第四个包。
6. 完整重启 Desktop 后验证原 GUI 与真实双工作区，不另开替代 Web server，也不承诺浏览器刷新足以更新 Host。
7. 回滚前停止相关任务，关闭自有连接并恢复明确备份。恢复旧全局 E 配置会恢复其原有误路由风险，应显著提示；需要隔离时保持 MCP 禁用，而不是默默恢复成“安全模式”。

## 11. 实施阶段与验证方法

### 阶段 A：实际宿主接口与可行性门槛

输出 API／版本记录及最小 fixture 原型，回答：

- `workingDirectory.ensure` 返回当前目录还是稳定 workspace；cd、workspace change、子代理、恢复分别如何取可信身份？
- 共享 preset generation 下能否提供 scoped 目录、动态 instructions、MCP resources？作用域事件与销毁钩子是什么？
- `createMcpToolDefinition` 是否可从实际包导入，raw callback 是否保持 deadline、取消、MCP error、结构化结果与 durable image 投影？
- stdio SDK／BAT 在实际 Electron／Windows 下如何可靠启动、处理带空格路径、stderr、退出码和有界关闭？
- 若需要客户端／核心改动，最小 seam 是什么？不要先实施整包复制再解释。

任何关键隔离 seam 未证明时，停止承诺通用支持，保留文档中的待验证结论。

### 阶段 B：通用 stdio 路由与假服务器测试

实现配置、可信 caller、按 owner 的 generation、single-flight、无 fallback 调度、工具与资源代理、最小只读状态。使用两个假 MCP，分别输出不可混淆的 workspace 标记，并独立记录收到的 operation、参数与请求次数。

### 阶段 C：PHEP adapter 与本地只读验证

完成实际工程解析、受控启动 env、ping 身份、catalog／instance 检查。先 fake PHEP 覆盖错误，再由 subagent 对真实绑定进行只读验证，遵循 ProjectH 的 MCP 调用规范。真实 Editor 写操作、启动／重启、PIE、编译必须另外授权。

### 阶段 D：配置入口、迁移与定向安装

经确认后接 owner GUI、保真安装、旧全局入口迁移；fixture 验证通过之后才改活动 profile。新 bundle 的具体文件与安装范围需开工前另行列出。

### 阶段 E：可选 HTTP／共享连接

只在实际需要时单独确认。HTTP tenant／账号／endpoint 身份不能用 URL 字符串替代；连接复用必须证明 session 隔离，凭据与远端目标切换纳入新的验证矩阵。

### 验证矩阵

| 场景 | 应证明的行为 |
|---|---|
| D／E 两会话同用 UE preset 并发 | 业务仅到各自 fake server；互不污染 schema、instructions、resources |
| GUI 切到另一标签但原任务仍在跑 | 路由仍来自执行 caller，不来自 GUI active tab |
| 无 binding 的非 UE 工作区／无 exec.agent | 明确不可用；任何 E／D server 的业务请求计数均不增加 |
| 同工程内 cd／越过已授权根 | 同工程不误重绑；越界拒绝或经已定义 workspace 事件重解析 |
| 子代理继承 D／同工程 cwd／跨根 E cwd | D 身份只用 D 的独立连接；工程内 cwd 不重绑；跨根 E cwd 拒绝；真正 E 身份须用 Host 登记的 E 根会话，父切换不偷偷改子身份 |
| 并发首次 acquire、上限、空闲回收 | 一 owner 一次初始化；不借用别的 owner 连接，退出不泄漏进程 |
| 等连接／等 ping 时切工作区 | 旧业务未发送；返回 route changed，不将旧参数改发新工程 |
| 发送后切工作区／断线／超时 | 不自动重放；保留原目标及 result unknown，不假称取消成功 |
| 配置 revision、HMR、恢复／fork | 新 generation 重新验证；旧工具／提示／资源不复活 |
| D 配置误填 E BAT、E project、陈旧父 env | 启动前拒绝／受控环境纠正；不接入 E Editor |
| ping 为 E、字段缺失、协议不兼容、同工程多实例 | 拒绝业务；不择另一工程“救活” |
| 工程别名、junction、UNC、路径大小写、空格 | 不字符串前缀串线；实体与 Gateway ID 策略可解释 |
| 相同 rawName 不同 schema／list_changed | 不共享不兼容目录；冲突 scope 无半套残留 |
| 跨 workspace cursor／旧 URI／server instructions | 不泄露旧工程内容，明确 stale；未授权工程不贡献提示 |
| 未知副作用工具／显式跨项目参数 | 保守拒绝或原授权约束；不声称脚本内容已经沙箱化 |
| owner／非 owner／principal 缺失的设置请求 | 无未授权命令配置能力，revision 冲突不覆盖 |
| 旧全局工具仍残留 | 检测并停止迁移完成声明；同名资源入口也查 |

假服务器断言应检查**完整收到的请求集合和计数**，不能用“抽样日志没看到 E”证明未误调用。身份探测本身可能触及候选端口；测试区分探测与业务，不把探测误报为业务写入。真实验证仅看双进程／双名称也不足，必须看调用结果与目标证据。

## 12. 下一工作区的开工交接

建议切到 OolongDSH 后发送：

> 读取 [方案文档](<./11-工作区MCP路由与工程隔离开发方案.md>)，先做阶段 A 的实际 Desktop API／版本核验和 fixture 原型计划。确认真实调用工作区、preset generation、工具目录／resources／instructions 的隔离扩展点，以及 createMcpToolDefinition 的复用方式。先列需要新增或修改的完整文件路径，不安装，不改活动 profile，不启动／重启 Editor，不做 UE 编译。确认接口和实施范围后再开发。

当前仓库已有大量不属于本方案的未提交／未跟踪改动，后续开发不要覆盖、打包进未知改动或混合提交。本轮只保存本文，未建立新路由插件、配置存储或测试 fixture；也未修改当前 E-bound 全局 MCP。

**交接结论：方向已确认，静态依据已整理；真正的通用隔离能力必须跨过阶段 A 的宿主接口门槛，并以阶段 B／C 的完整目标证据证明，不能由 preset 配置或命名分离直接推导。**
