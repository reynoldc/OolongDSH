# taihu-oauth patches

Local patches for `@tencent/dsh-plugin-taihu-oauth` 0.10.1, applied to the copy installed in
`~/.dsh/profiles/<profile>/node_modules/@tencent/dsh-plugin-taihu-oauth`. Two independent changes:

## 1. `readJsonBody` no longer depends on `Content-Length`

`lib/index.js` read the settings-panel POST body only when a `Content-Length` header was present.
When the browser request arrives chunked (or an intermediary strips the header) the body is treated
as empty, so every panel action failed with `找不到服务器（args={}）` because `args` was `{}`.
The patched version reads the stream to the end; a body-less request still resolves to `{}`
because `end` fires immediately.

Effect: clicking **连接 / 断开** in Settings → 太湖认证 works.

## 2. Manual token (PAT) authentication mode

Adds `authMode` (`taihu` | `pat`) per server, plus a per-server `token` field and a shared
`patToken` default. In `pat` mode the plugin skips discovery / DCR / authorization entirely and
mounts the `dsh-mcp-client` entry with the token as a static `Authorization: Bearer` header —
enough for gateways that accept a Taihu personal access token
(issue one at <https://tai.it.woa.com/user/pat>).

Host side (`lib/index.js`):

- config schema gains `patToken`, `mcpServers[].authMode`, `mcpServers[].token`
- `restoreOne` mounts PAT servers on startup and re-mounts when the token changes; an emptied
  token unmounts the tools
- `connectOne` short-circuits to `connectPat` for PAT servers
- PAT state reuses the `grants` table shape (`issuer: 'pat'`, `accessTokenExpiresAt: 0`) so status,
  mount and disconnect keep sharing one code path; nothing schedules a refresh

Client side (`lib/client.js`):

- every server card gets an authentication segmented control and a password token field
  (commits on blur)
- the add-server form can create PAT servers directly
- a "default token" block holds the shared token
- `mcpServers` writes now round-trip `authMode` / `token`, so editing one field no longer resets
  the other

## Applying

From the plugin package root (the directory containing `lib/`):

```sh
git apply -p1 /path/to/taihu-oauth-index.patch
git apply -p1 /path/to/taihu-oauth-client.patch
```

Both patches are against 0.10.1 as published to `mirrors.tencent.com/npm/`. Re-installing or
upgrading the plugin overwrites `lib/*.js`, so re-apply afterwards (or upstream them — the
`readJsonBody` fix and PAT mode are both generic).

Note: `core.autocrlf` may turn the patched files into CRLF; that only changes line endings.

## Verification performed

- `/taihu-oauth/api/status` reports PAT servers `connected: true`; disconnect → connect round-trip
  returns `已断开 km（token 保留）` then `已用手动令牌连接 km`
- MCP tools stay callable through the plugin-mounted entries (`mcp__iwiki__*`, `mcp__tapd__*`,
  `mcp__km__*`)
- the settings section was rendered off-line against a React stub (62 components, 0 errors) because
  the client bundle is only served to an authenticated browser session
