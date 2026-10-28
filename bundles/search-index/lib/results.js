export async function saveFullResult(ctx,exec,filename,text) {
  const sessionId=exec.agent?.session?.header?.id;
  const store=ctx.get('spillStore');
  if(!sessionId||!store)return undefined;
  try{return await store.saveText({owner:{sessionId},source:{kind:'tool',toolName:exec.name,callId:exec.callId,label:'result'},suggestedName:filename,content:text});}
  catch(error){ctx.logger.warn(`search-index: complete result could not be saved: ${error}`);return undefined;}
}
export function recoveryText(spill){return spill?`Full result stored at: ${spill.locator}. ${spill.retrievalHint}`:'The complete result could not be saved; narrow pattern or path to see more.';}
