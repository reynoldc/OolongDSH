import path from 'node:path';
import {realpath,stat} from 'node:fs/promises';

export function fail(code,message){const error=new Error(message);error.code='WORKSPACE_MCP_'+code;return error;}
export function absolute(value){return typeof value==='string' && value.length>0 && value.length<=4096 && !/[\x00-\x1f]/.test(value) && path.isAbsolute(value) && (process.platform!=='win32'||/^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(value));}
export async function canonical(value,kind='directory'){
  if(!absolute(value))throw fail('PATH','需要完整绝对路径。');
  let result,info;try{result=await realpath(value);info=await stat(result);}catch{throw fail('PATH','配置的本地路径不可用。');}
  if(kind==='directory'?!info.isDirectory():!info.isFile())throw fail('PATH','配置的路径类型不符。');
  return path.normalize(result);
}
export function contains(root,value){const rel=path.relative(root,value);return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));}
export function freeze(value){if(value&&typeof value==='object'&&!Object.isFrozen(value)){for(const item of Object.values(value))freeze(item);Object.freeze(value);}return value;}
export function checkSignal(signal){signal?.throwIfAborted();}
