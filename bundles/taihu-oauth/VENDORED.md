# taihu-oauth（内置副本）

`@tencent/dsh-plugin-taihu-oauth` 的完整源码副本，随仓库存放以便离线安装、审阅与复现。

| 项 | 值 |
|---|---|
| 上游 | <https://git.woa.com/mingqingguo/dsh_plugins> → `packages/taihu-oauth` |
| 上游提交 | `96a429d90f4a902522be9a64f9b82a32dab80a60`（2026-11-19） |
| 基线版本 | `0.10.1`（`mirrors.tencent.com/npm/` 上的发布版） |
| 许可证 | MIT（上游 `package.json` 声明；上游仓库未单独提供 LICENSE 文件） |
| 本地改动 | **有**，见下节；差异另存为 `patches/taihu-oauth-*.patch` |

## 与上游的差异

`lib/index.js` 与 `lib/client.js` 包含两处本地改动，其余文件与 0.10.1 逐字节相同
（`lib/oauth.js`、`lib/callback-server.js`、`cordis.patch.yml`、`package.json` 未经修改）：

1. **`readJsonBody` 不再依赖 `Content-Length`**
   面板 POST 以分块传输（或中间层剥掉该头）时上游会当作空 body，所有面板操作报
   `找不到服务器（args={}）`。改为读到流结束；无 body 的请求 `end` 立即触发，仍解析为 `{}`。

2. **新增「手动令牌（PAT）」认证方式**
   每台服务器可设 `authMode: taihu | pat`；`pat` 模式跳过发现 / DCR / 授权，直接把令牌作为
   静态 `Authorization: Bearer` 挂载 `dsh-mcp-client`，适用于接受太湖个人访问令牌的网关
   （令牌申请：<https://tai.it.woa.com/user/pat>）。宿主侧支持每台 `token` 与共享 `patToken`，
   改令牌热重挂载、清空即下线工具；面板侧新增认证方式选择与令牌输入框（失焦保存）。

完整逐行差异：`patches/taihu-oauth-index.patch`、`patches/taihu-oauth-client.patch`
（基线为 0.10.1 原版，`git apply -p1` 可直接作用于本目录）。

## 同步上游

```sh
# 取上游新版本，在本目录重新生成差异，确认只有预期的两处改动
git -C <dsh_plugins 克隆> pull
diff -u <克隆>/packages/taihu-oauth/lib/index.js  lib/index.js
diff -u <克隆>/packages/taihu-oauth/lib/client.js lib/client.js
```

升级后先按上游 `README.md` 的说明重跑 `npm run check` 与两个回归测试（`tests/` 随目录一起保留），
再复测面板「连接 / 断开」与 PAT 挂载。上游若已合入上述任一改动，删除对应本地分叉即可。

## 未收录

`AGENTS.md`（48 KB 开发笔记）与根目录若干 `*-test.mjs` 冒烟脚本依赖真实 profile 模块解析，
未纳入本副本；需要时从上游取。
