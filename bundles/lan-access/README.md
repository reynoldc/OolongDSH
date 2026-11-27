# @local/dsh-lan-access

让手机通过私有网络（例如 iOA 内网 VPN）访问这台办公机上运行的 DSH Web UI，
前面挡一层 HTTP Basic Auth。

DSH 桌面版启动时把 Web 服务绑在 `127.0.0.1` 上，端口由操作系统随机分配，
所以同一个网络里的手机根本没有可连的地址。本插件在私有地址上再开一个监听端口，
鉴权之后把请求交给 DSH 自己的监听器。

## 为什么不是普通的反向代理

`nginx` 这类反代透传的是手机的 `Host` 头（`10.30.154.16:7788`），而 DSH 用 `Host`
判断「这是不是本机所有者」：

| 判断点 | 位置 | 透传 LAN Host 的结果 |
|---|---|---|
| `/api` 的 Host/Origin 围栏 | `isTrustedApiRequest` | 403 |
| 浏览器会话 cookie 的 authority 绑定 | `BrowserAuth` | 401 |
| 各插件「socket 回环 **且** Host 回环」的围栏 | git-graph、dshmarket、dsh-better-sidebar 等 | 403/400 |

通行的解法是把公网 authority 加进信任名单，再为每个只认回环的插件做路径例外
（`@tencent/dsh-plugin-remote` 走的就是这条路，它需要维护一份 `mirrorPrefixes`）。

本插件走另一条路：因为它跑在 DSH 进程内部，可以直接**把请求改写成回环形状**
再发给 DSH —— `Host: 127.0.0.1:<dsh端口>`、`Origin` 同步改写、`Sec-Fetch-Site:
same-origin`。于是上面三处判断点全部自然通过，**不需要放宽任何信任名单，
也不需要按插件维护例外路径**。

副作用是：会话 cookie 的签发与校验用的是同一个回环 authority，所以照常工作；
浏览器把它存在 LAN authority 下并在后续请求里带回，插件原样透传。

## 装了什么

```
index.js              宿主插件：生命周期、地址上报、前端注入
lib/listener.js       LAN 监听器（第二个 http.Server），Basic Auth 闸门
lib/forward.js        把请求改写成回环形状后转发（HTTP + WebSocket）
lib/auth.js           Basic Auth + 签名会话 cookie + 失败冷却
lib/inner-auth.js     用进程启动令牌兑换 DSH 自己的浏览器会话 cookie
lib/client-script.js  注入 <head> 的经典脚本
lib/net.js            地址换算与可用地址枚举
```

### 为什么需要 inner-auth

DSH 的 `/api` 只答带签名浏览器 cookie 的请求，而那个 cookie 是用**进程启动令牌**
在根路径兑换出来的。手机既没有令牌，令牌也只打印在桌面版根本不落盘的日志里。

所以监听器自己完成这次兑换（和浏览器首次访问做的完全同一件事），把换到的 cookie
挂到每个转发请求上。结果是**手机上只需要 Basic Auth 一个凭据**，不用去找令牌。

cookie 只存在内存里，绑定的是回环 authority —— 正好是监听器向上游呈现的那个
authority，所以校验通过。监听器还会把这个 cookie 名从客户端 cookie 里剔掉（它绑定
在 LAN authority 上，上游必然不认），同时保留其它插件在同一 origin 上设的 cookie。

前端注入只做两件事，且只在非回环来源上生效（桌面窗口不受影响）：

1. `__DSH_TRANSPORT__.ownsHost = true`。官方把「配置面仅限本机」实现为
   `connection.isLoopback = transport?.ownsHost === true || isLoopbackHostname(location.hostname)`，
   `http://10.x.x.x` 两个条件都是假，于是设置文档控制器不挂载 —— 设置、凭据、
   Agent 预设、产出物全都打不开。这是渲染判断，不是授权判断，服务端照样逐请求鉴权。
2. 补 `crypto.randomUUID`。它只在安全上下文里存在，纯 HTTP 的内网来源没有，
   官方 bundle 一调用就整页白屏。

## 配置

写在 profile 的用户补丁层（`$DSH_HOME/profiles/<name>/cordis.patch.yml`），
同 `id` 的行会整行替换 bundle 里的默认行：

```yaml
- id: lan-access
  name: '@local/dsh-lan-access'
  config:
    listenHost: 0.0.0.0      # 或写死某张网卡的 IP
    listenPort: 7788
    basicAuth:
      username: oolong
      password: <足够长的随机密码>
```

| 键 | 默认 | 说明 |
|---|---|---|
| `listenHost` | `0.0.0.0` | 绑定地址。`0.0.0.0` 在 DHCP 换地址后仍然可用；只想暴露一张网卡就写那张网卡的 IP。 |
| `listenPort` | `7788` | 手机用的固定端口。DSH 自己的端口是随机的，所以必须另给一个。 |
| `basicAuth` | 无 | `{ username, password }`。**没配就不启动监听**，并在日志里说明原因。 |
| `allowedClients` | `[]` | 精确的客户端 IP 白名单，空数组表示不限。 |
| `sessionDays` | `30` | 会话 cookie 有效期。 |
| `realm` | `DSH` | 浏览器登录框显示的 realm。 |
| `maxFailures` | `10` | 同一 IP 的失败次数上限。 |
| `failureWindowMs` | `60000` | 失败计数的衰减窗口。 |
| `blockMs` | `300000` | 触发上限后的冷却时长。 |
| `printLoginUrl` | `true` | 启动日志里打印带令牌的登录地址。 |

改配置约 10 秒内热重载，不用重启；改动 `node_modules` 里的代码才需要重启。

## 首次登录

手机浏览器直接打开 `http://<办公机内网IP>:7788/`，输入配置里的用户名和密码即可。
没有令牌要抄，也没有额外的一次性链接。

> 登录后浏览器会记住 Basic Auth 凭据与一个签名会话 cookie（`dsh-lan-session`，
> 默认 30 天）。换密码会让所有既有会话 cookie 立刻失效。
>
> 启动日志里还会打印一条 `备用登录（令牌）…?token=` 的地址 —— 那是在
> inner-auth 兑换不可用时（例如某个版本改掉了 `authenticatedUrl` 接缝）的退路，
> 正常情况用不到。

## 安全模型

- **能连到端口 + 知道密码 = 这台机器的完整 DSH 控制面**，包括终端、文件读写、
  会话与凭据。桌面端当前的权限预设是 `danger-full-access` + 审批 `never`，
  所以这等价于把本机的命令行交出去。只在可信网络里开。
- **Basic Auth 走明文 HTTP**，同一网段内可被嗅探。iOA VPN 本身加密链路时问题不大；
  不放心就在前面再套一层 TLS 终止。
- 会话 cookie 用 HMAC-SHA256 签名，密钥由密码派生 —— 改密码即让所有既有 cookie 失效。
- 密码、用户名比较都用固定长度摘要 + `timingSafeEqual`，不泄露长度或前缀。
- 同一 IP 连续失败 `maxFailures` 次后进入冷却，冷却期内**正确密码也一律 429**，
  避免在线爆破。
- 转发时丢弃调用方的 `Authorization`，也丢弃 `Forwarded` / `X-Forwarded-*` /
  `X-Real-IP`（有些插件看到转发痕迹就直接 403）。
- 进程会话 cookie 由监听器替所有已通过 Basic Auth 的客户端持有，不在浏览器与日志中出现。
- 关闭插件即关闭端口，桌面端行为不变。

## 限制

- **子路径部署不支持**，应用必须挂在 `/`。
- LAN 地址是 IP 而不是域名；用域名访问会因为 authority 不匹配而 403。
- 纯 HTTP 不是安全上下文，除 `crypto.randomUUID` 外，剪贴板等少数浏览器能力
  仍可能不可用。
- 界面本身是桌面布局，窄屏体验建议另装纯前端的移动端适配插件。

## 验证

```sh
node --test test/*.test.mjs
```

覆盖：Basic Auth 正误、会话 cookie 签发/篡改/过期/改密码失效、失败冷却、
回环形状改写（`Host`/`Origin`/`Sec-Fetch-Site`）、剥离 `Authorization` 与转发痕迹、
保留客户端 `Cookie` 且只替换 DSH 会话 cookie、进程会话兑换与缓存/失效、
WebSocket 101 隧道、无凭据的升级被拒、IP 白名单、上游未绑定时的 503。
