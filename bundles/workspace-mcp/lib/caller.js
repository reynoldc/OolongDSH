import {canonical,contains,freeze,fail,checkSignal} from './paths.js';

/** Host registry + immutable Session header; never tab, ambient initiator, process.cwd or cd. */
export function createCallerResolver(ctx,scopeOf){return async(agent,signal)=>{
  checkSignal(signal);
  if(!agent||ctx.agents.get(agent.id)!==agent||agent.id!==agent.session?.id||scopeOf(agent.ctx)!==agent)throw fail('CALLER','调用者不是当前存活 Agent。');
  agent.ctx.fiber.assertActive();
  const workspacePath=await canonical(agent.session.header.cwd);
  const workspace=await ctx.workspaceRegistry.resolveByPath(workspacePath);
  if(!workspace||ctx.workspaceRegistry.get(workspace.id)!==workspace||await canonical(workspace.path)!==workspacePath)throw fail('WORKSPACE','会话没有已注册的稳定工作区。');
  // Registry missing-path membership is insufficient. Validate the actual live header above,
  // and either explicit workspace accounting or exact same-process runtime child ownership.
  const accounted=workspace.sessionIds.includes(agent.id);
  const ownedChild=ctx.agents.list().some(parent=>parent!==agent&&ctx.agents.isOwnedBy(agent.id,parent));
  if(!accounted&&!ownedChild)throw fail('WORKSPACE','会话尚未归属已授权工作区。');
  const cwd=await canonical(await ctx.workingDirectory.ensure(agent,signal));
  if(!contains(workspacePath,cwd))throw fail('OUTSIDE_WORKSPACE','当前执行目录超出稳定工作区；MCP 已拒绝，不重绑其他工程。');
  checkSignal(signal);if(ctx.agents.get(agent.id)!==agent||scopeOf(agent.ctx)!==agent)throw fail('CALLER','调用者已失效。');agent.ctx.fiber.assertActive();
   if(ctx.workspaceRegistry.get(workspace.id)!==workspace||!workspace.sessionIds.includes(agent.id)&&!ctx.agents.list().some(parent=>parent!==agent&&ctx.agents.isOwnedBy(agent.id,parent)))throw fail('WORKSPACE','工作区或调用者归属已失效。');
  return Object.freeze({agent,agentId:agent.id,workspaceId:workspace.id,workspacePath,cwd});
};}
