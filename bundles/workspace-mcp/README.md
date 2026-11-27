# 工作区 MCP · @local/dsh-workspace-mcp

首版为 owner 授权的、按实际 Agent／Workspace 路由的 stdio MCP。它是独立 Host bundle，不改官方安装体，不由 GUI 当前标签或 Host cwd 决定目标，不会自动回退旧全局连接。总体约束见 [设计方案](<../../docs/11-工作区MCP路由与工程隔离开发方案.md>)，当前生产路由／live／迁移验收以 [实现与验收](<../../docs/13-工作区MCP实现与验收.md>) 为准；源码、fixture 通过不等于已安装到活动 Desktop。

## 组成与状态

[Host patch](<cordis.patch.yml>) 注册 store、router、owner settings API 和浏览器入口。设置页从实际 workspace registry 选择工作区；配置存于当前 profile 的 `workspace-mcp.settings.json`，不写入仓库、不执行项目推荐命令、不编辑整个 profile patch。env 仅存在本机配置，设置页不显示或编辑值，缺省保存保留已有 env。

[store](<lib/settings.js>) 使用 revision 冲突检查和原子写入；[owner API](<lib/settings-api.js>) 对 read/save/removeBinding 全部要求明确 owner principal，缺 principal 和非 owner 均拒绝。[router](<lib/router.js>) 不因 bundle 激活或只读设置而启动进程；无绑定工作区保持 dormant。真实调用者进入 scope 时才可 acquire，按每 Agent 隔离 generation；配置改变／Agent 销毁撤销旧目录、资源和 instructions，并关闭自有连接。失败或目标改变不重放业务请求。

通用 unverified binding 只能称“配置已选定，远端身份未验证”；连接成功不等于授权或工程可信。PHEditorPortal 必须使用 strict 模式及 PHEP validator，核对预期工程、实际 public meta/schema 和同一 pinned instance。旧同名全局／preset 工具或 resource provider 尚存时拒绝发布，不能靠新逻辑名称声称完成迁移。

## 定向构建与安装

[client builder](<../../scripts/build-workspace-mcp-client.mjs>) 将 [客户端源](<client/index.js>) 与 [样式](<client/style.css>) 生成 [浏览器产物](<lib/client.js>)，无需 bundler、安装或 Web server。[统一目录](<../../scripts/bundles.json>) 将本包作为第四项；[bootstrap](<../../bootstrap.ps1>) 仅为所选包运行 builder 并打包。无选择参数表示全部目录；并行未验收修改时须显式选择，不要全量打包。

单独安装的定向命令（不会禁用旧全局 PHEP）：

```powershell
.\bootstrap.ps1 -Profile desktop -SelectedBundles '@local/dsh-workspace-mcp'
```

安装会备份本机 MCP 设置；不修改既有绑定，不自动迁移旧固定 PHEP 行，不启动或重启 Editor，不编译 UE。正式安装与旧行迁移必须经用户确认。用户已批准的本次 desktop 安装＋精确旧 E 禁用可用[离线完成脚本](<../../scripts/complete-workspace-mcp-install.ps1>)：完全退出 Desktop／CLI／Node writer 后在外部 PowerShell 手动执行，运行中保持停写，SUCCESS 后由用户重开。它先只安装本包，再 dry-run／prepare／hash 守卫／apply，最后验证私有安装快照并写成功回执；不创建绑定、不自动重试／恢复。`-WhatIf` 无写；疑似 writer／CIM 不可读均拒绝；缺离线依赖缓存也拒绝。回执只证明离线安装与旧行禁用，不代表原 GUI 和真实持久化通过。Host 新版本须在完整重启后验证原 GUI，不通过替代 server 验收。

## 安全诊断与测试

[实际诊断](<../../scripts/diagnose-runtime.mjs>) 的 `--activate` 使用私有 DSH home 和实体 profile snapshot，禁用监听行、不开 Server、不调用模型、不改活动配置。它依据实际 layers 条件检查本包，旧三包 profile 不因新目录缺包被误报；显式要求本包时仍 fail closed。

含本包时会复制实际 `workspace-mcp.settings.json` 至私有 profile，检查 store/router、owner read、缺 principal／非 owner 拒绝、env redaction 和浏览器 client graph；不创建 Agent、不组装 prompt、不调用 ensure/acquire。`WORKSPACE_MCP_DORMANT_CHECK` 要求连接、pending、owners、requests、Agents 全部为零。这只证明 dormant 的无路由副作用及注册链，不证明远端工程身份、双工作区隔离或已关闭实际 live 连接。

定向回归：

```powershell
node --test tests/runtime.test.mjs
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/bootstrap.tests.ps1
```

[Loader 回归](<../../tests/runtime.test.mjs>) 覆盖完整源快照、MCP-only 源选择、旧三包实际 profile、显式缺包失败及本机配置不变；[bootstrap 回归](<../../tests/bootstrap.tests.ps1>) 使用 fake builder/pnpm 与私有 home，检查 MCP-only 不构建／打包旧包、builder 失败无写、保真及设置备份，不进行真实安装。生产 router、owner/client RPC、PHEP 及真实 harness 的证据分别由专门测试和验收记录提供，不与此注册诊断混为一层。

## 边界

首版不承诺 HTTP tenant 隔离、跨 Agent 有状态共享、任意 Python／绝对路径的 OS 沙箱，也不自动启动／重启 Editor、执行 PIE 或编译。资源 URI／cursor 属于当前 owner generation，跨工作区或旧 generation 必须重新列举；连接失败、超时或发送后 route 改变会报告未确认结果，不假称远端回滚。PHEP 仅身份控制 ping 允许有界 90 秒发现＋HTTP 预算，discover／describe 与实际业务仍默认 15 秒；router 在实际发送业务时才启动业务计时器，不用它截断前后身份复核，调用者取消／generation 撤销仍覆盖全部阶段。
