# Beautiful Talk · 对话美化

参考 [Borluse/DSH-Work 的 beautiful-talk](https://github.com/Borluse/DSH-Work/tree/main/beautiful-talk) 的功能，在 OolongDSH 安装中增加第四个 bundle：`@local/dsh-beautiful-talk`。

## 显示方式

按用户选择，**图形和 Callout 在助理正文原位置渲染，而不是在回合末尾追加**。

- `mermaid` / `mermaidjs` / `mmd` 围栏代码块渲染为 SVG；其余代码块显示源代码并支持复制。
- 图形在自身的 Shadow DOM 内挂载，并携带渲染器自带的样式表（`--_node-fill` 等调色板变量）。样式被限制在 Shadow Root 内，既不会被宿主样式覆盖，也不会影响应用其他区域。
- 默认自动选择 Catppuccin 深浅配色、透明背景。每个图形提供主题、背景输入，以及图形/源码切换。
- 渲染失败保留源码及错误原因；流式更新经过 160 ms 合并，源码变更时不显示旧图，组件卸载取消待渲染任务。
- `> [!TIP]`、`NOTE`、`WARNING`、`CAUTION` 及原参考项目的常见别名显示为可展开卡片；`-` 默认折叠，`+` 默认展开。正常流式追加保留用户的展开选择。
- Callout 使用 `.5px` 细描边 + 左侧 `3px` 强调条、`10px` 圆角，配色取自 `--dsw-alias-state-*` 主题 token，随明暗模式自动切换，不依赖 `color-mix()`。`warning` 使用 🚧。折叠沿用原生 `details`/`summary` 语义。
- 图片附件、思考正文仍交给 DSH 对应公开插槽。文件链接使用当前会话的 `openFile`，`#L24` 等位置交给宿主处理。
- 不提供“原始 Markdown”切换按钮：助理正文始终使用本插件的美化渲染，卸载/禁用插件即恢复官方助理渲染器。

## 为什么没有直接搬原插件

参考项目未声明可见的插件源码许可证，因此本包仅参考行为，未复制它的插件实现。当前 Desktop 0.2.1-rc.3 未暴露助理 Markdown 的 code/blockquote 局部插槽；直接搬原项目会全局扫描、移动 React 管理的 DOM。

本包改用公开 `conversation.chat.node` 的 `assistant-step` 注册点，提供自己的 React Markdown 视图。所有 DOM 均由组件管理；不扫描页面、不改会话日志、不改提示词、不替换应用根，也不修改 Desktop 官方安装体。思考与附件子插槽完整声明，由框架管理注册/撤销。

**这是原位置显示兼容版，不是官方 Markdown 渲染器的无差别替身。** 使用 markdown-it 通用 Markdown、表格和链接；不提供官方数学公式、语法高亮、文件悬浮缩略图、图片灯箱等所有扩展。网页链接使用浏览器新标签，本地 Markdown 图片显示为可点击文件链接。图形主题/背景目前是组件级显示选择，切换视图或重启后不持久化，未移植上游“borluse 工程功能”设置页。思考摘要使用简洁可展开样式。

## 安装

仓库提交构建产物，正常安装**不需下载构建依赖**。从仓库根运行：

```powershell
.\bootstrap.ps1 -Profile desktop
```

该脚本以统一 `scripts/bundles.json` 为源，打包四个 bundle，保留用户 patch/其它依赖，并验证实际 Loader 和 Client artifact。更新已有包需要重启 Desktop；新包安装后的实时状态以插件管理器返回为准。不承诺仅刷新页面就能加载替换后的 Host 模块。

只安装本包可在 Harness 插件管理器中选此目录；不要手工编辑 profile manifest 或在活动 profile 里运行 pnpm。

## 开发

只有改源码才需要在**本包目录**安装开发依赖并重新构建，使用 DSH bundled Node/pnpm。禁止在 profile 目录构建。

```powershell
& $node $pnpm install --ignore-scripts
& $node scripts/build.mjs
& $node scripts/validate.mjs
```

实际执行时 `$node` / `$pnpm` 应替换为 `load_workspace_dependencies` 返回路径。esbuild 是明确执行的本地构建，不运行依赖安装脚本。构建产物内联 Mermaid、Markdown parser、SVG sanitizer，唯一外部库 React 由宿主提供。

## 安全与许可

- Markdown 原始 HTML 禁用，所有普通文字由 React 转义，链接解码后重新检查协议。
- SVG 使用 DOMPurify 3.4.17 清理，拒绝脚本、foreignObject、外部链接和动态 SVG 元素；渲染器样式表单独清洗，只保留引用文档内元素（`#id`）的 `url()`，移除 `@import` 与外部资源。图形限制 50,000 字符与 500 个常见边标记。此限制不是严格图复杂度证明，巨大/复杂布局仍可能耗时，失败可查看源代码。
- 本地原创代码采用 MIT；第三方不全是 MIT。beautiful-mermaid 为 MIT，elkjs 为 EPL-2.0，DOMPurify 选择 Apache-2.0，另有 BSD-2-Clause 与 Python-2.0 等。完整许可证与源码来源随 `THIRD-PARTY-NOTICES` 分发。

## 验证边界

自动测试覆盖解析、URL安全、图形输入限制、生成文件协议和真实 Desktop Loader/Client graph。没有浏览器控制时只能确认 live 插槽注册，**不能据此宣称实际页面截图、主题效果、滚动定位和所有交互均已验收**。
