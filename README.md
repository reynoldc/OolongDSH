# OolongDSH

用于定制 DeepSeek Harness Desktop 的配置仓库：UE 开发预设、路径索引、UE 辅助工具和工作区 MCP 路由。

## 当前状态

**索引 0.8.0：会话「搜索索引」新增「路径索引搜索效率」面板，把成功的索引 `glob` 拆成「快照等待」与「路径匹配」两段计时，显示平均匹配、平均等待、有结果占比与最慢单次匹配；重建导致的慢响应不再被当成匹配慢。** 旧 Host 显示「尚未提供分段计时」，不当作已测 0 ms。统计口径与部署验证见 [会话统计记录](docs/09-会话搜索索引统计.md)。保留彩色仪表盘（0.6.0）、索引外目录排行与一键加入、源码符号索引、standard / UE 共享索引、独立设置页、执行批次 guidance 和 log_evidence 有界日志证据工具。 最新验证见 [速度优化记录](docs/08-执行批次与日志证据减负.md)，设置页说明见 [设置页记录](docs/06-standard接入与索引设置页.md)。历史验证见 [第二阶段记录](docs/05-索引第二阶段验证.md)、[故障修复记录](docs/03-UE预设激活故障修复.md)；设计见 [设计讨论](docs/02-UE模式工具增删与全局索引设计.md)。

之前的 smoke/schema 测试绕过了真正的 Loader，不能证明 Desktop 会采纳这些插件。新验证会用安装中的 Electron/Node、实际 app.asar 模块、真实预设注册器及 agent scope 检查：

- 两个官方层及所选 bundle 是否完整解析；目录现有四个包，已安装的旧三包 profile 不因新增目录项被误报缺包；
- `ue` 是否注册，是否带 `broken`；
- `glob`、`grep`、`search_index`、`log_evidence`、`ue_export_asset`、`wait_agents`、`exit_plan_mode` 是否实际可见。
- standard/UE 中是否包含有界的执行批次提示，不删除 Review、plan-mode 和项目授权约束。
- 当实际 profile 含工作区 MCP 时，store/router/owner settings API 与浏览器 client graph 是否激活；未请求路由的诊断保持 dormant、连接和请求为零。此检查不证明远端工程隔离，生产路由与 live 验收见 [工作区 MCP 验收](<docs/13-工作区MCP实现与验收.md>)。

这证明的是**注册、激活和工具可见性**，不代表资产导出、等待超时/取消、索引所有语法与失效逻辑已经全覆盖。

## 安装或更新

继续使用 Desktop，不需要另开 CLI profile。建议退出应用后在 Windows PowerShell 5.1 或 PowerShell 7 中运行：

```powershell
.\bootstrap.ps1 -Profile desktop
```

只更新本次速度优化包（其它并行 bundle 保持原样）：

```powershell
.\bootstrap.ps1 -Profile desktop -SelectedBundles '@local/dsh-search-index','@local/dsh-oolong-preset'
```

只更新工作区 MCP（此命令只安装，不禁用旧全局 PHEP）：

```powershell
.\bootstrap.ps1 -Profile desktop -SelectedBundles '@local/dsh-workspace-mcp'
```

此选择只运行 [工作区 MCP client builder](<scripts/build-workspace-mcp-client.mjs>)、复制／打包该包；不会重建或打包其它脏 bundle。无选择参数表示整个四包目录，不适合混入未验收的并行开发。

本次已授权安装＋旧 E 全局行禁用时，建议使用[离线完成脚本](<scripts/complete-workspace-mcp-install.ps1>)。先完全退出 Desktop（含托盘），结束 Node／DSH CLI 和其他 profile 编辑器，然后在**外部 PowerShell** 执行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\complete-workspace-mcp-install.ps1
```

可先加 `-WhatIf` 检查；发现 Desktop 或疑似 writer 正在运行会拒绝，不能用它绕过停写。脚本只选工作区 MCP，使用离线 pnpm、真实 bundled Electron、精确 legacy dry-run、唯一备份与 SHA256 守卫，禁用已确认的旧 E BAT／cwd 行；不创建绑定、不关闭或启动应用、不追加自动回滚。依赖缓存缺失会失败而不联网。运行期间别提前重开 Desktop。成功回执仍标记 `offline-complete-gui-live-pending`；看到 SUCCESS 后手动重开原 Desktop，才继续 owner 设置／持久化／工程身份验收。备份可能含秘密，应保持私有。失败时安装或 patch 可能已变，保留输出的备份路径和 before hash，不盲目重跑。详细边界见[验收记录](<docs/13-工作区MCP实现与验收.md>)。

只更新会话「搜索索引」统计标签页：

```powershell
.\bootstrap.ps1 -Profile desktop -SelectedBundles '@local/dsh-search-index'
```

先结束正在执行的任务，完整退出 Desktop（包括托盘）并重新打开，再刷新原来的会话页；只刷新浏览器不会重新加载后端。若标签已出现但 `/api/searchIndexAnalytics/read` 返回 HTTP 404，运行中的 Host 可能仍是更新前版本；完整重启后仍失败时再检查插件激活。窄屏标签可能折叠在「更多」里。统计只覆盖启用采集后的调用，不补填当前对话早先的历史数据。

只预览，不创建备份、不打包、不诊断：

```powershell
.\bootstrap.ps1 -Profile desktop -WhatIf
```

新 [安装脚本](bootstrap.ps1) 的流程：

1. 只为所选包生成客户端产物，再使用 Desktop 自带 Electron 检查仓库源快照的实际 bundle 激活；失败就停止。
2. 备份目标 profile 的 manifest、用户 patch、工作区 MCP 本机设置、锁文件与包管理元数据。
3. 按 [统一安装列表](<scripts/bundles.json>) 和显式选择集，用 bundled Node/pnpm 打成新的 tgz，**只更新所选依赖**。目录现有四包，不擅自加入未知目录。
4. 保留其他依赖、bundle 顺序和未知 JSON 字段；**不覆盖用户 patch**。
5. 对实际安装副本重复真实 Loader 激活检查；失败则非零退出并恢复配置文件。包目录不保证回滚，脚本会如实提示。
6. 重启 Desktop 后，新模块版本才用于现有应用。

旧 `-Refresh` 参数保留，但不再删除整个 `@local`、`.pnpm` 或锁文件。现在每次安装都使用新的打包快照，避免固定 `file:` 目录的陈旧缓存。历史 `-NoInstall` 和 `-NoVerify` 参数不再允许制造半安装或跳过真实验证。

打包产物和备份留在目标 profile 内，便于恢复。不要手工删除仍被 manifest 引用的 tgz。

## 四个包

| 包 | 内容 |
|---|---|
| [search-index](bundles/search-index/README.md) | host `searchIndex` 服务、索引版 glob、排除感知 grep、索引管理工具 |
| [ue-tools](bundles/ue-tools/README.md) | 资产 T3D 导出、等待子代理；子路径均具备 Cordis `apply`/`inject` |
| [oolong-preset](bundles/oolong-preset/README.md) | `ue`（UE 开发）与 `lite-dev`（精简开发）两个预设模式；`ue` 保留 planning，去掉 workflow/schedule/fork |
| [workspace-mcp](<bundles/workspace-mcp/README.md>) | owner 设置、真实调用者工作区路由、每 Agent stdio generation、严格 PHEP 校验与设置页；无绑定保持 dormant |

UE 和 standard 各自在自己的 scope 使用同一个 Host 索引服务；standard 只替换原搜索工具，保留 workflow、schedule 和 fork 等其它声明。共享 skill 措辞更新、UE export/wait_agents 深度行为验证仍未完成。

设置中新增独立 **“搜索索引”** 页：选择工作区，编辑额外根、排除目录和 TTL，保存/刷新/重建/清空/取消构建。保存的机器设置位于 `$DSH_HOME/storages/search-index/settings.json`，按工作区隔离；不改写项目文件或整个 profile patch。保存配置不主动重建，下一次查询检测变更，或点击重建立即更新。

会话的 **“搜索索引”** 标签页新增 **“索引外目录搜索排行”**：按工作区隔离，聚合当前会话保留窗口中真实根外回退的成功 glob 搜索；显示次数、累计工具耗时和最近搜索，并可一键将精确目录追加到对应工作区的额外根。下方请求筛选不影响该排行，不将普通文件访问／grep／主动扫描误计为索引缺口。加入操作检查目录、配置修订和排除规则，不覆盖其它配置、不主动建库；磁盘根、排除祖先、已覆盖或根数量上限会明确提示。设计与验证见 [会话搜索统计](docs/09-会话搜索索引统计.md)。

历史工具审计表混入了新工具到旧 baseline，工具数和净 schema 字节不应作为准确成果。以真实运行时返回的工具 catalog 为准；诊断不启动 Desktop-owned Office 注入，数量与完整 Desktop 不一定相同。

## 第三方插件：dsh-better-sidebar

侧边栏工作台（文件树/编辑器/终端/Side-Chain/Git/子代理页 + 底部面板），通过官方 bundle 通道装进 desktop profile，**不经过** `bootstrap.ps1`：

```powershell
# 宿主为 Desktop 0.2.1-rc.3，插件取 0.28.2（0.2.1-rc.1+ 对应版本）
$exe = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe"
$cli = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js"
$env:ELECTRON_RUN_AS_NODE = '1'
& $exe --expose-internals $cli plugin --profile desktop add dsh-better-sidebar@0.28.2
```

- 该命令只往 profile `package.json` 增加一条依赖和 `dsh.profile.bundles` 末尾一项，**不改** `cordis.patch.yml`；`bootstrap.ps1` 的保真检查会保留这条依赖和 bundle 项，可以继续用它定向更新 Oolong 包。
- 不要在用户 patch 里再手写 `- insert: dsh-better-sidebar`，否则会双挂载（两个侧边栏、`/sidebar/api` 路由重复）。
- 插件自行注册 `/sidebar/*` 路由。本次安装后宿主在没有重启的情况下已挂载这些路由（`/sidebar/api/*` 返回插件自己的 `{"ok":false,"error":{"code":"forbidden"}}`，`/sidebar/bundle/*` 返回 `forbidden`，都是 trust fence 拒绝未授权请求，属正常）；浏览器标签页仍需**硬刷新**（Ctrl+Shift+R）才会加载新的客户端模块。若 HMR 被关闭，则需重启 Desktop。
- 安装前备份在 `~/.dsh/profiles/desktop/oolong-backups/sidebar-<时间戳>`。

## 独立运行真实验证

[诊断脚本](scripts/diagnose-runtime.mjs) 创建一个独立的临时 DSH home/profile：实体复制配置和依赖，禁用 HTTP 监听必需行，不开第二 Web server、不调用模型、不改活动会话。

```powershell
$exe = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe"
$runtime = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\app.asar\dsh"
$profile = "$env:USERPROFILE\.dsh\profiles\desktop"
$env:ELECTRON_RUN_AS_NODE = '1'
& $exe --expose-internals .\scripts\diagnose-runtime.mjs $runtime $profile --activate 2>&1 | ForEach-Object { $_.ToString() }
# 按实际 profile 输出 BUNDLE_CHECK_PLAN、条件检查及 PASS；失败为非零退出
```

加 `--source` 检查仓库源快照，不加则检查实际安装副本。源快照可用 `--source-packages=@local/dsh-workspace-mcp --selected-packages=@local/dsh-workspace-mcp` 只替换并要求工作区 MCP；未选择源包保留实际安装副本。直接诊断已安装 profile 时，只检查其实际 layer；旧三包 profile 输出 `WORKSPACE_MCP_CHECK_SKIPPED`，显式 `--selected-packages` 要求缺失包仍会非零退出。

存在工作区 MCP 时，诊断实体复制本机设置至私有 profile，再检查 owner-only API、env 不泄露、store/router 激活和 client graph；输出 `WORKSPACE_MCP_API_CHECK`、`WORKSPACE_MCP_DORMANT_CHECK`、`WORKSPACE_MCP_CLIENT_GRAPH_CHECK`。不创建 Agent、不组装 prompt、不调用 `router.ensure`、不请求 transport，既有 binding 也不会启动 MCP 进程。客户端 graph fetch 是进程内服务调用，不监听 HTTP。PowerShell 必须用管道或显式等待 GUI 子进程退出；直接 `& Electron.exe` 可能异步返回，不能据此判断成功。

自动回归：

```powershell
node --test tests/runtime.test.mjs tests/index-runtime.test.mjs tests/settings-api-runtime.test.mjs tests/search-client.test.mjs tests/index-policies.test.mjs tests/standard-transform.test.mjs tests/efficiency.test.mjs tests/speed-runtime.test.mjs
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/bootstrap.tests.ps1
node --test bundles/search-index/test/pattern.test.mjs bundles/search-index/test/root-policy.test.mjs bundles/search-index/test/glob-parity.test.mjs bundles/search-index/test/log-evidence.test.mjs
```

[真实运行时测试](tests/runtime.test.mjs) 使用 fixture profile，不操作真实 Desktop 配置。[安装测试](tests/bootstrap.tests.ps1) 使用临时仓库、临时 home 和 fake pnpm/diagnostic 覆盖失败路径与数据保真，不进行真实安装。

## 已知边界

- 不能通过普通 Node 从磁盘文件名推断 app.asar 内的实际包版本；使用 Desktop Electron 才能确认。
- 用户 patch 中同名预设会改变合并结果。脚本不自动删除该配置；预检报错时应先审查冲突，再做明确迁移。
- 引擎根应按机器配置；当前设计选择 `D:\EngineSource\Engine`，不是项目内同名目录。不要把此路径套用到所有 UE 项目。
- 启动恢复功能可备份用户 patch 并禁用自定义 bundle；正常安装不应改官方安装体。
- previous README 中“全部完成”和“所有指标都已测准”的断言已撤回。
