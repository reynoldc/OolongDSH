import path from 'node:path';
import {readFile,mkdir,writeFile,rename,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {canonical,absolute,freeze,fail} from './paths.js';

const NAME=/^[A-Za-z0-9_-]{1,64}$/;
const FIELDS=new Set(['serverName','command','args','cwd','env','enabled','identityMode','validator','projectFile']);
export async function validateBinding(workspace,input,previous){
  if(!workspace||typeof workspace.id!=='string'||!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!FIELDS.has(key)))throw fail('CONFIG','MCP 配置格式无效。');
  if(!NAME.test(input.serverName)||!absolute(input.command)||!absolute(input.cwd)||!Array.isArray(input.args)||input.args.length>64||input.args.some(a=>typeof a!=='string'||a.length>4096||/[\x00\r\n]/.test(a)))throw fail('CONFIG','服务器名、命令、参数或启动目录无效。');
  if(input.enabled!==undefined&&typeof input.enabled!=='boolean')throw fail('CONFIG','enabled 必须是布尔值。');
  if(!['strict','unverified'].includes(input.identityMode)||input.validator!==undefined&&input.validator!=='phep')throw fail('CONFIG','身份验证模式无效。');
  if(input.identityMode==='strict'&&!input.validator)throw fail('CONFIG','严格模式需要已注册的身份校验器。');
  if(input.serverName==='PHEditorPortal'&&(input.validator!=='phep'||input.identityMode!=='strict'))throw fail('CONFIG','PHEditorPortal 必须使用严格 PHEP 身份校验。');
  if(input.projectFile!==undefined&&!absolute(input.projectFile))throw fail('CONFIG','工程文件必须是绝对路径。');
  const env=input.env??previous?.env??{};
  if(!env||typeof env!=='object'||Array.isArray(env)||Object.keys(env).length>64||Object.entries(env).some(([k,v])=>!/^[_A-Za-z][_A-Za-z0-9()]*$/.test(k)||typeof v!=='string'||v.length>8192||v.includes('\0')))throw fail('CONFIG','环境变量配置无效。');
  const workspacePath=await canonical(workspace.path),command=await canonical(input.command,'file'),cwd=await canonical(input.cwd);
  return freeze({id:previous?.id??randomUUID(),workspaceId:workspace.id,workspacePath,serverName:input.serverName,command,args:[...input.args],cwd,env:{...env},enabled:input.enabled??true,identityMode:input.identityMode,...input.validator?{validator:input.validator}:{},...input.projectFile?{projectFile:await canonical(input.projectFile,'file')}:{}});
}
/** Machine-local configuration. Only the owner RPC is a public writer. */
export class WorkspaceMcpStore {
  revision=0; bindings=[]; tail=Promise.resolve(); listeners=new Set();
  constructor(file,{validate=validateBinding}={}){this.file=file;this.validate=validate;}
  async load(){
    let doc;try{doc=JSON.parse(await readFile(this.file,'utf8'));}catch(error){if(error.code==='ENOENT')return;throw fail('CONFIG','工作区 MCP 设置无法读取。');}
    if(doc?.version!==1||!Number.isSafeInteger(doc.revision)||doc.revision<0||!Array.isArray(doc.bindings)||doc.bindings.length>128)throw fail('CONFIG','工作区 MCP 设置版本或格式无效。');
    if(Object.keys(doc).some(key=>!['version','revision','bindings'].includes(key)))throw fail('CONFIG','设置包含未知字段。');
    const storedFields=new Set([...FIELDS,'id','workspaceId','workspacePath','revision']),seen=new Set(),ids=new Set();
    for(const b of doc.bindings){
      if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(key=>!storedFields.has(key))||typeof b.workspaceId!=='string'||!b.workspaceId.length||b.workspaceId.length>256||typeof b.id!=='string'||!b.id.length||b.id.length>256||ids.has(b.id)||!absolute(b.workspacePath)||!NAME.test(b.serverName)||!Number.isSafeInteger(b.revision)||b.revision<1||b.revision>doc.revision||!absolute(b.command)||!absolute(b.cwd)||!Array.isArray(b.args)||b.args.length>64||b.args.some(a=>typeof a!=='string'||a.length>4096||/[\x00\r\n]/.test(a))||typeof b.enabled!=='boolean'||!['strict','unverified'].includes(b.identityMode)||b.validator!==undefined&&b.validator!=='phep'||b.identityMode==='strict'&&b.validator!=='phep'||b.serverName==='PHEditorPortal'&&(b.identityMode!=='strict'||b.validator!=='phep')||b.projectFile!==undefined&&!absolute(b.projectFile)||!b.env||typeof b.env!=='object'||Array.isArray(b.env)||Object.keys(b.env).length>64||Object.entries(b.env).some(([k,v])=>!/^[_A-Za-z][_A-Za-z0-9()]*$/.test(k)||typeof v!=='string'||v.length>8192||v.includes('\0')))throw fail('CONFIG','保存的 MCP 绑定无效。');
      const key=b.workspaceId+'\0'+b.serverName;if(seen.has(key))throw fail('CONFIG','保存的 MCP 绑定重复。');seen.add(key);ids.add(b.id);
    }
    this.revision=doc.revision;this.bindings=freeze(doc.bindings);
  }
  list(){return this.bindings;}
  forWorkspace(id){return this.bindings.filter(b=>b.workspaceId===id&&b.enabled);}
  subscribe(fn){this.listeners.add(fn);return ()=>this.listeners.delete(fn);}
  update(workspace,input,expectedRevision){return this.mutate(expectedRevision,async()=>{
    const previous=this.bindings.find(b=>b.workspaceId===workspace.id&&b.serverName===input.serverName);
    const checked=await this.validate(workspace,input,previous);
    return [...this.bindings.filter(b=>b!==previous),freeze({...checked,revision:expectedRevision+1})];
  });}
  remove(workspaceId,serverName,expectedRevision){return this.mutate(expectedRevision,async()=>this.bindings.filter(b=>b.workspaceId!==workspaceId||b.serverName!==serverName));}
  mutate(expectedRevision,prepare){
    const operation=this.tail.catch(()=>{}).then(async()=>{
      if(expectedRevision!==this.revision)throw fail('CONFLICT','设置已被另一窗口修改，请刷新后重试。');
      const next=await prepare();if(next.length>128)throw fail('LIMIT','MCP 绑定数量超过上限。');
      const revision=this.revision+1;await mkdir(path.dirname(this.file),{recursive:true});
      const tmp=this.file+'.'+randomUUID()+'.tmp';try{await writeFile(tmp,JSON.stringify({version:1,revision,bindings:next},null,2)+'\n',{encoding:'utf8',flag:'wx',mode:0o600});await rename(tmp,this.file);}finally{await rm(tmp,{force:true});}
      this.bindings=freeze(next);this.revision=revision;
      // Synchronous invalidation immediately follows durable publication. Never await a new target/replay.
      for(const listener of this.listeners)listener({revision});
      return {revision};
    });this.tail=operation;return operation;
  }
}
export const name='workspace-mcp-store';
export async function apply(ctx){
  const profile=ctx.get('profileContext');
  if(!absolute(profile?.dir))throw fail('CONFIG','宿主活动 profile 目录不可确认。');
  const directory=await canonical(profile.dir);
  const store=new WorkspaceMcpStore(path.join(directory,'workspace-mcp.settings.json'));await store.load();
  ctx.provide('workspaceMcpStore',store);ctx.effect(()=>async()=>{await store.tail.catch(()=>{});});
}
