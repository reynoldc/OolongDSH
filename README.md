# OolongDSH

用于定制 DeepSeek Harness Desktop 的配置仓库：UE 开发预设、路径索引、UE 辅助工具，以及 [Beautiful Talk 对话美化](<bundles/beautiful-talk/README.md>)。

## 当前状态

**索引 0.3.0：standard 与 UE 共享索引，保留已验收的设置页，新增执行批次 guidance 和 log_evidence 有界日志证据工具。** 最新验证见 [速度优化记录](docs/08-执行批次与日志证据减负.md)，设置页说明见 [设置页记录](docs/06-standard接入与索引设置页.md)。历史验证见 [第二阶段记录](docs/05-索引第二阶段验证.md)、[故障修复记录](docs/03-UE预设激活故障修复.md)；设计见 [设计讨论](docs/02-UE模式工具增删与全局索引设计.md)。

**Beautiful Talk（对话美化）本轮更新：**

- Callout 修掉「只有左侧竖条有色」的缺陷：`border` 与 `background` 改用 `--dsw-alias-border-l1`、`--dsw-alias-bg-module-platform` 等主题 token，不再依赖 `color-mix()` 混色；保留 `.5px` 细描边、`3px` 左侧强调条、`10px` 圆角，`warning` 图标改为 🚧。
- Callout 的 `note/tip/warning/danger` 别名表补齐上游的 `quote`、`cite`；未写标题时按视觉样式回落默认标题（如 `[!bug]` 显示 `CAUTION`）。
- **移除「原始 Markdown」切换按钮**：删除 `turnTail` 插槽注册、`TurnMarkdownControl`、每轮显示状态存储（`src/turn-display.js`）及其专属测试文件。助理正文始终使用插件的美化渲染，卸载或禁用插件即恢复官方渲染器。
- Mermaid 图形继续在 Shadow DOM 内挂载并携带渲染器样式表，保持与宿主样式隔离。

一次失败的尝试记录在案：曾把 Callout 从 `<details>` 改成 `<section>` + 自定义标题行加折叠按钮，导致 `assistant-step` 渲染崩溃、整条回复空白，已回退。**该形态未采用**，当前折叠语义仍来自原生 `details`/`summary`；在此之前的验证只做了静态文本断言，不能证明运行时安全。

之前的 smoke/schema 测试绕过了真正的 Loader，不能证明 Desktop 会采纳这些插件。新验证会用安装中的 Electron/Node、实际 app.asar 模块、真实预设注册器及 agent scope 检查：

- 两个官方层及统一安装列表中的四个 Oolong bundle 是否完整解析；
- `ue` 是否注册，是否带 `broken`；
- `glob`、`grep`、`search_index`、`log_evidence`、`ue_export_asset`、`wait_agents`、`exit_plan_mode` 是否实际可见。
- standard/UE 中是否包含有界的执行批次提示，不删除 Review、plan-mode 和项目授权约束。
- Beautiful Talk 的客户端模块是否出现在真实 client module graph 中，并能被 `fetchBundle` 提供。

这证明的是**注册、激活和工具可见性**，不代表资产导出、等待超时/取消、索引所有语法与失效逻辑已经全覆盖。

## 安装或更新

继续使用 Desktop，不需要另开 CLI profile。建议退出应用后在 Windows PowerShell 5.1 或 PowerShell 7 中运行：

```powershell
.\bootstrap.ps1 -Profile desktop
```

只更新本次速度优化包（其它并行 bundle 保持原样）：

```powershell
.\bootstrap.ps1 -Profile desktop -SelectedBundles '@local/dsh-search-index','@local/dsh-ue-preset'
```

只预览，不创建备份、不打包、不诊断：

```powershell
.\bootstrap.ps1 -Profile desktop -WhatIf
```

新 [安装脚本](bootstrap.ps1) 的流程：

1. 使用 Desktop 自带 Electron 检查仓库源快照的真实预设激活；失败就停止。
2. 备份目标 profile 的 manifest、用户 patch、锁文件与包管理元数据。
3. 按 [统一安装列表](<scripts/bundles.json>)，用 bundled Node/pnpm 将四个包打成新的 tgz，**只更新这四个依赖**；客户端构建产物随仓库，不在正常安装中下载构建依赖。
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
| [ue-preset](bundles/ue-preset/README.md) | UE persona 与工具配置，保留 planning，去掉 workflow/schedule/fork |
| [beautiful-talk](<bundles/beautiful-talk/README.md>) | 原位置 Mermaid 图形（Shadow DOM 隔离样式）、Callout、源码回退 |

UE 和 standard 各自在自己的 scope 使用同一个 Host 索引服务；standard 只替换原搜索工具，保留 workflow、schedule 和 fork 等其它声明。共享 skill 措辞更新、UE export/wait_agents 深度行为验证仍未完成。

设置中新增独立 **“搜索索引”** 页：选择工作区，编辑额外根、排除目录和 TTL，保存/刷新/重建/清空/取消构建。保存的机器设置位于 `$DSH_HOME/storages/search-index/settings.json`，按工作区隔离；不改写项目文件或整个 profile patch。保存配置不主动重建，下一次查询检测变更，或点击重建立即更新。

历史工具审计表混入了新工具到旧 baseline，工具数和净 schema 字节不应作为准确成果。以真实运行时返回的工具 catalog 为准；诊断不启动 Desktop-owned Office 注入，数量与完整 Desktop 不一定相同。

## 独立运行真实验证

[诊断脚本](scripts/diagnose-runtime.mjs) 创建一个独立的临时 DSH home/profile：实体复制配置和依赖，禁用 HTTP 监听必需行，不开第二 Web server、不调用模型、不改活动会话。

```powershell
$exe = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe"
$runtime = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\app.asar\dsh"
$profile = "$env:USERPROFILE\.dsh\profiles\desktop"
$env:ELECTRON_RUN_AS_NODE = '1'
& $exe --expose-internals .\scripts\diagnose-runtime.mjs $runtime $profile --activate 2>&1 | ForEach-Object { $_.ToString() }
# 正常输出 ACTUAL_ROSTER（ue无broken）、UE_TOOL_CHECK、PASS；失败为非零退出
```

加 `--source` 检查仓库源快照，不加则检查实际安装副本。PowerShell 必须用管道或显式等待 GUI 子进程退出；直接 `& Electron.exe` 可能异步返回，不能据此判断成功。

自动回归：

```powershell
node --test tests/runtime.test.mjs tests/index-runtime.test.mjs tests/settings-api-runtime.test.mjs tests/search-client.test.mjs tests/index-policies.test.mjs tests/standard-transform.test.mjs tests/efficiency.test.mjs tests/speed-runtime.test.mjs
node --test tests/beautiful-talk.test.mjs bundles/beautiful-talk/test/diagram.test.mjs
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
