// This module is runtime-independent so the scoped policy can be regression-tested.
export const GLOBAL_TOOLS = new Set([
  'read', 'write', 'edit', 'glob', 'grep', 'read_image', 'pwsh', 'bash',
  'working_directory', 'job_list', 'job_output', 'job_kill', 'skill',
  'web_search', 'web_fetch', 'ask_user_question', 'todo_write', 'exit_plan_mode',
  'subagent', 'subagent_fork', 'send_message', 'interrupt_agent', 'list_agents',
  'list_subagent_models', 'present', 'sidebar_open', 'render_ui', 'validate_dsh_ui',
]);

export const DEVELOPMENT_POLICY = `你处于「精简开发」模式。这是通用的软件开发预设，不绑定任何项目、框架、版本控制系统或测试命令。
先按任务范围读取相关项目约定、依赖清单及现有脚本，再沿用项目实际工具链；不要预设 npm、特定框架或替换依赖。搜索先限定相关目录、文件类型和关键字，结果过多时收窄，不反复扫全仓库。
优先完成局部、最小必要改动，不顺手重构无关代码。简单任务直接执行；多步或高风险任务才列待办或展开计划。只在真实计划模式调用 exit_plan_mode，且必须经该工具批准才能实施。独立且足够大的子任务才委派普通子代理，简单任务不拆分；本模式不提供 workflow 编排、持久目标或提醒。
按改动风险选择现有验证：优先相关检查、测试及必要构建，不把全量测试当普遍门槛，也不把编译成功当业务正确。失败要调查；未覆盖的路径、无法验证的环境与剩余风险要明确说明。认证、授权、资金、数据迁移与备份仍须设计及边界验证，不因精简降低正确性。
不自动生成设计、实施、结果文档堆。公开 API、架构、配置或运行方式改变时更新相关现有文档；用户明确要求文档时照做。最终回复通常简洁说明改动、验证和未解决项，中文软目标 200–400 字，复杂任务按需扩展。证据只放关键结论与可访问路径，不倾倒完整日志。
使用隔离测试数据和环境。不未经请求使用真实数据或凭据、重启用户现有服务、部署、迁移、提交或推送。任务确需且在授权范围内的依赖安装或测试服务可以执行；超出范围或影响不明时先确认。保留宿主的权限、沙箱、文件观察和后台作业收尾规则；隐藏工具只是能力目录精简，不是安全隔离。
技能保持可用，但不强制任何特定项目技能；仅在用户点名或任务真正匹配时加载。需要 UE、办公协作、设计生成或 DSH 插件管理时提示换标准或相应专用模式，不用 shell 绕过本模式隐藏的专用工具。`;

export const OPTIONAL_UI = `GenUI is available, not mandatory in this preset. Use ordinary concise prose, lists, code blocks and file links for routine coding replies, progress, and small comparisons. There is no UI requirement based solely on item count, numbers or status reporting.
When the user requests structured or interactive output, or it materially improves clarity, load the genui skill for the component vocabulary. Use a dsh-ui JSON fence for inline output, or render_ui for a self-contained tool-row card. Preserve the conversation language. Pass a JSON object, never a serialized string, to render_ui. Keep the installed renderer and validation behavior unchanged. Validate nontrivial fences with validate_dsh_ui and follow its diagnostics and native_fence_json exactly. Actions requiring the model return as [genui-action]; client-only state stays local. Do not request secrets in UI.`;

export function hiddenGlobals(schemas) {
  return schemas.map(({ name }) => name)
    .filter(name => name !== 'run_code' && !GLOBAL_TOOLS.has(name)).sort();
}

export function optionalRenderTool(original) {
  const parameters = structuredClone(original.parameters);
  if (!parameters.properties?.spec) throw new Error('render_ui schema changed: missing spec property');
  parameters.properties.spec.description = 'GenUI component tree as a JSON object for a requested or useful structured tool-row card. Routine prose and coding reports do not require UI.';
  return { ...original, parameters };
}
