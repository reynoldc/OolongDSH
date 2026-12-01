# @tencent/dsh-plugin-taihu-oauth

> 本包是 [dsh_plugins](https://git.woa.com/mingqingguo/dsh_plugins) monorepo 的 `packages/taihu-oauth`。

为 DeepSeek Harness 提供「一键连接需要**太湖统一认证**（Tencent Taihu OAuth）的 MCP 网关」的能力，**支持任意多个 MCP 服务器**（每台独立 OAuth、独立 token、独立工具命名空间）。

官方 `@deepseek-ai/dsh-mcp-client` 只支持静态 header 认证，无法完成太湖的标准 OAuth 2.1 授权码 + PKCE + 动态客户端注册（DCR）流程。本插件补齐这条链路：设置面板配置多个 MCP 服务器，逐个在浏览器完成太湖认证后，自动把每个网关工具注册为 `mcp__<serverName>__*`，并在 token 到期前自动刷新。

## 功能

- **两种授权模式（local / remote，面板可切）**：
  - `local`（默认）：dsh 与浏览器同机——宿主自己唤起浏览器、回调走 `127.0.0.1` 随机端口，流程阻塞等待；
  - `remote`：浏览器在别的设备上（公网域名 / 手机）——回调固定为 `<公网入口地址>/taihu-oauth/callback`，
    宿主**不打开浏览器**，改为把授权链接交到设置面板（也可由连接工具返回给模型），
    「等浏览器确认」的过程不阻塞面板与工具调用，完成后卡片自动变成「已连接」。
- **远程专属配置**：remote 模式下在面板填写「公网入口地址」（如 `https://dsh.example.com`），
  面板会实时预览将要注册的回调地址；切换模式即时生效（volatile 配置，无需重启）。
- **设置面板（GUI，多服务器）**：设置 → 「太湖认证」页面——
  - 每台 MCP 服务器一张卡片：网关 URL / 工具命名空间（serverName）/ 启用开关
  - 每张卡独立显示连接状态（未连接 / 已连接 / 需重新授权）与 token 到期时间
  - 每张卡独立「连接」「断开」「删除」按钮
  - 底部「添加服务器」表单：填入 URL + serverName 即可新增一台
  - 实时连接进度（发现授权服务器 → 注册客户端 → 等待授权 → 交换 token → 挂载）
  - 等待授权时卡片上直接给出**授权链接 + 「打开授权页」+「复制链接」**
- **多服务器**：配置以 `mcpServers[]` 数组存于 `$DSH_HOME/settings.yaml`，每台服务器独立 OAuth 授权（独立 PKCE + DCR + token + refresh）
- **一键授权**：`dsh_taihu_connect` 触发完整 OAuth 流程（可带 `id`/`url`/`serverName` 只连一台，省略则依次连全部）——
  1. 从网关 401 的 `WWW-Authenticate` 发现授权服务器（RFC 9728 resource indicator）
  2. 拉取授权服务器元数据
  3. 动态客户端注册（DCR，RFC 7591，太湖为公钥客户端 `token_endpoint_auth_method=none`）
  4. 打开浏览器完成太湖统一认证（手机 iOA 确认）
  5. 授权码 + PKCE S256 换 token
- **自动挂载**：每台服务器拿到 token 后，通过 `ctx.loader` 动态配置独立的 `@deepseek-ai/dsh-mcp-client` 条目（id 由 url+serverName 哈希生成），注入 `Authorization: Bearer <token>`，工具名 `mcp__<serverName>__*`
- **自动刷新**：每台服务器 token 到期前 60s 用 refresh_token 静默刷新并更新条目；刷新失败标记 `needsReauth`
- **状态/断开**：`dsh_taihu_status` / `dsh_taihu_disconnect` 可带参数只看/只断一台，省略则汇总全部
- **持久化**：token / 客户端元数据存于 DSH storage domain（`$DSH_HOME/storages`，0700），重启恢复；旧版单服务器数据自动迁移为 `mcpServers[0]`

## 安装

> **前置要求：dsh `^0.2.2-rc.5`（实测基准 0.2.2-rc.5）；更早的 dsh 继续用 `0.9.x`（`^0.2.0-rc.2`）/ `0.10.0`（`^0.2.2-rc.3`）。** 本插件使用 0.1.7 起的设置表单 API
> （`.volatile()` 配置 + `ctx.configForms`），在 0.1.7 之前的版本上无法工作。若主程序仍是旧版，请先升级 dsh 再安装。

**推荐：内网 npm 源**（包已发布到 `https://mirrors.tencent.com/npm/`），一条命令，装完自动进 `dsh.profile.bundles`：

```sh
dsh plugin --profile web add @tencent/dsh-plugin-taihu-oauth
```

> dsh 默认开启插件热重载（`dsh-hmr` + `dsh-client-hmr`，0.2.0-rc.2 起即有）：装完通常无需重启，刷新页面即可。
> 若面板里没出现新版本，或提示 `restart-required`，再重启 `dsh web`。

**离线兜底：本地 tgz**（目标机访问不到内网源时用）：

```sh
cd dsh-plugin-taihu-oauth
pnpm pack                                    # 生成 tencent-dsh-plugin-taihu-oauth-<version>.tgz
dsh plugin --profile web add ./tencent-dsh-plugin-taihu-oauth-<version>.tgz
# 同上：热重载生效，个别情况才需要重启 dsh web
```

> ⚠️ **从无 scope 的旧包名（`dsh-plugin-taihu-oauth`）升级上来时，必须 remove 旧包再 add 新包**
> ——包名变了，只 `add` 不会替换旧条目，会双注册。详见 [AGENTS.md](./AGENTS.md) §4.2。

## 使用

装好后**打开设置面板（左下角 ⚙️ → 「太湖认证」）**，即可：

- 顶部选择**授权模式**（本机 / 远程），远程模式填「公网入口地址」并核对预览的回调地址
- 每台 MCP 服务器一张卡片：URL / serverName / 启用开关，独立「连接」「断开」「删除」
- 查看每台连接状态（未连接 / 已连接 / 需重新授权）与 token 到期时间
- 底部「添加服务器」表单：填入 URL + serverName 新增一台（如 `https://prod.mcp.it.woa.com/app_iwiki_mcp/mcp3` + `iwiki_taihu`）
- 点击「连接」手动发起太湖认证（本机模式浏览器自动打开；远程模式在卡片上给出授权链接，点「打开授权页」或复制到任意浏览器完成手机 iOA 确认）
- 查看连接进度（发现授权服务器 → 注册客户端 → 等待授权 → 交换 token → 挂载；等待期间授权链接一直可见）

也可以直接对模型说「连接太湖 TAPD」，或让模型调用：

```
dsh_taihu_connect                        # 依次连接所有已启用服务器
dsh_taihu_connect serverName: iwiki_taihu  # 只连一台
```

之后每台服务器工具以 `mcp__<serverName>__*` 出现。

> 远程模式（`mode: remote`）下，连接调用会**立即返回授权链接**（`detail.authorizeUrl`），
> 需要把链接交给使用者在浏览器打开完成太湖认证；随后用 `dsh_taihu_status` 确认是否已连接。

## 配置

默认配置为空 `mcpServers: []`，**全部在设置面板（⚙️ → 太湖认证）添加**；也可在 profile 的 `cordis.patch.yml` 预置默认服务器：

```yaml
- id: taihu-oauth
  config:
    mode: local                             # local（默认）| remote，面板可切
    publicBaseUrl: ''                       # 仅 remote 需要：如 https://dsh.example.com
    mcpServers:
      - url: https://mcpgw.knot.woa.com/tapd/
        serverName: tapd_taihu
        enabled: true
      - url: https://prod.mcp.it.woa.com/app_iwiki_mcp/mcp3
        serverName: iwiki_taihu
        enabled: true
    scope: openid profile offline offline_access
    clientName: '@tencent/dsh-plugin-taihu-oauth'
    openBrowser: true                       # local 专用；false 时打印授权 URL 手动打开
    callbackTimeoutMs: 300000
    requestTimeoutMs: 15000
    refreshSkewMs: 60000
    persist: true
```

`mode` / `publicBaseUrl` / `mcpServers` / `openBrowser` 在 schema 上标为 volatile，因此可以在设置面板直接编辑，
写入当前 profile 的配置 patch，**改完即时生效，无需重启**。

> 0.1.7 起 DSH 的设置服务改为「Config schema + profile patch」模型，字段必须标 `.volatile()`
> 才会出现在设置面板；配置文档从旧的 `$DSH_HOME/settings.yaml` 一次性导入当前 profile
> （原文件改名为 `settings.yaml.imported`），存量 `taihu-oauth` 配置会自动迁移，无需手工处理。

## 远程部署（remote 模式）

典型场景：dsh 跑在容器/服务器上，你通过 nginx 反代 + 公网域名（或手机）访问 Web GUI，
浏览器和 dsh **不在同一台机器**。此时：

- 宿主既没有可用浏览器（无 `xdg-open` / `DISPLAY`），
- `127.0.0.1` 也只会指向**你自己设备**的回环地址，回调永远回不到宿主。

把模式切成 **远程** 并填公网入口地址即可，插件会：

1. 把 DCR 的 `redirect_uri` 注册成 `<公网入口地址>/taihu-oauth/callback`（固定路径，注册在 dsh webServer 上的 exact 路由）；
2. 不在宿主打开浏览器，而是在卡片的进度条里给出**授权链接**（可复制 / 一键打开）；
3. 「等待浏览器确认」期间不阻塞：连接调用与工具调用立即返回，换 token、挂载、排刷新仍在后台完成，
   面板轮询进度，成功后卡片自动变「已连接」（也可用 `dsh_taihu_status` 查）。

要求与注意：

| 项 | 说明 |
|---|---|
| 公网入口地址 | 必须 `https://域名`（回环地址允许 `http://`），不能带子路径；面板会实时预览回调地址 |
| nginx Basic Auth | 若整站套了 Basic Auth，浏览器跳到回调地址会先弹登录框；建议给 `/taihu-oauth/callback` 加 `auth_basic off;` |
| 回调路由不设信任围栏 | 它是太湖授权页发起的跨站顶层跳转（`Sec-Fetch-Site: cross-site`、通常无 `Origin`），套 `/api` 那套围栏必然 403。安全性由一次性随机 `state`（必须命中等待表）+ 仅存宿主内存的 PKCE `code_verifier` 保证；该路由不返回任何凭据，`state` 不匹配时无任何副作用 |
| 取消语义 | 断开服务器 / 从配置删除 / 卸载插件都会取消等待中的授权，旧链接再点只会得到 400，不会把服务器「连回来」 |
| 超时 | 默认 5 分钟（`callbackTimeoutMs`）未收到回调即失败，重新点「连接」会拿到新链接 |

## 工具

| 工具 | 说明 |
|---|---|
| `dsh_taihu_connect` | 执行太湖 OAuth 授权并挂载 MCP 工具；可带 `id`/`url`/`serverName` 只连一台，省略则连全部已启用服务器。**remote 模式下立即返回授权链接**（`detail.authorizeUrl`），由使用者打开完成认证 |
| `dsh_taihu_status` | 查看各服务器连接状态、token 到期、是否需要重新授权；等待远程授权时给出授权链接 |
| `dsh_taihu_disconnect` | 断开：移除对应 mcp-client 条目（工具下线）、停止刷新调度、取消等待中的授权；可带参数只断一台 |

## 安全

- token / client_secret 只存本机 storage domain，绝不进日志、配置树或会话历史
- OAuth state 防 CSRF，PKCE S256 防授权码劫持
- local 模式：回调服务器只绑定 `127.0.0.1` 随机端口，用完即关
- remote 模式：回调路由 `/taihu-oauth/callback` **不套 `/api` 那套 Host/Origin 围栏**（回调是太湖授权页发起的跨站顶层跳转，
  套围栏必然 403）；它只接受命中「等待表」的一次性随机 `state`，不返回任何凭据，state 不匹配时无副作用，
  换 token 仍需要只存宿主内存的 PKCE `code_verifier`
- 断开时不撤销 token（可重连复用）；彻底清除授权请到太湖 iAM 授权管理页或删除 storage

## 与 dsh-mcp-connector 的关系

[dsh-mcp-connector](https://github.com/duhu2000/dsh-mcp-connector) 是通用连接器（含市场、多厂商），本插件是太湖认证的**专用轻量实现**：无外部依赖、单网关开箱即用、工具面更聚焦。两者可共存，但连接同一个网关时 serverName 需不同。

## 开发

```sh
npm run check                                  # 零依赖自检：语法 + 包名一致性 + 六条不变量 + 打包清单
npm test                                       # 跑下面两个回归用例（串行，会先按需下载 .deps/）
npm run release -- --dry-run                   # 只跑检查与查重，不改文件、不发布

# 两个回归测试（自包含：依赖下载到 .deps/，不读 profile 的旧版依赖）
node tests/adapt-dsh-017.test.mjs              # volatile 配置 / 热更新 / configForms 四种链路
node tests/remote-mode.test.mjs                # remote 模式端到端（假太湖：DCR → 授权链接 → 公网回调 → 挂载）

# 测试默认跑 0.2.2-rc.5 线（tests/_deps.mjs 的 COMPANIONS 已登记到 rc.5）；回归旧线时切环境变量
TAIHU_TEST_DSH_VERSION=0.2.0-rc.2 npm test
```

测试的宿主版本线由 `tests/_deps.mjs` 的 `COMPANIONS` 表决定（默认 `0.2.2-rc.5`，
配套 cordis `4.1.0` / schemastery `3.19.0` / cosmokit `1.9.0`），换 dsh 版本时先改那张表。

`tests/adapt-dsh-017.test.mjs` 覆盖：Host 侧 volatile 配置形态与三工具注册、`loader/volatile-update`
热生效（增删服务器免重启）、断开语义、客户端 bundle 加载与 `configForms` 三种写入分支（接受 / 主机拒绝 / 传输失败）。

`tests/remote-mode.test.mjs` 覆盖：公网入口地址缺失时在发起授权前报错、`connect` 立即返回授权链接、
DCR 上报公网 `redirect_uri`、进度/状态携带 `authorizeUrl`、回调路由（未知 state 400 且无副作用 /
正确 state 200 并后台完成换 token+挂载+持久化 / state 一次性）、面板热切换 local→remote、断开取消等待。

旧的 `*.mjs` 冒烟脚本依赖 profile 的模块解析（即主程序版本），升级 dsh 后可继续使用：

```sh
cp smoke-test.mjs gui-api-test.mjs client-bundle-test.mjs ~/.dsh/profiles/web/ && cd ~/.dsh/profiles/web
node smoke-test.mjs                            # 基础 apply + 工具注册
node gui-api-test.mjs                          # 设置面板 API 路由（status/connect/disconnect/progress/围栏）
node client-bundle-test.mjs                    # 客户端 bundle 加载 + settings.section 注册
```

## License

MIT
