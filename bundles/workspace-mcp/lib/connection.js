import {canonical,checkSignal,fail,freeze} from './paths.js';

export async function createSdkConnection(binding,{signal,timeout=15000,onChanged=()=>{},onClosed=()=>{}}={}){
  const {Client}=await import('@modelcontextprotocol/client');
  const {StdioClientTransport}=await import('@modelcontextprotocol/client/stdio');
  checkSignal(signal);
  // Generic commands are pinned to existing canonical executable and startup directory.
  if(await canonical(binding.command,'file')!==binding.command||await canonical(binding.cwd)!==binding.cwd)throw fail('PATH_CHANGED','启动配置实体已变更。');
  const client=new Client({name:'oolong-workspace-mcp',version:'0.1.0'},{capabilities:{},versionNegotiation:{mode:'auto'}});
  const transport=new StdioClientTransport({command:binding.command,args:binding.args,cwd:binding.cwd,env:binding.env,stderr:'pipe',maxBufferSize:4*1024*1024});
  // Drain, but do not persist stderr: plugins may print secrets or foreign targets.
  transport.stderr?.on('data',()=>{});
  let closing;const connection={client,transport,pid:null,closed:false,
    rawRequest(method,params={},options={}){checkSignal(options.signal);return client.request({method,params},{timeout:options.timeout??timeout,...options});},
    close(){return closing??=(async()=>{connection.closed=true;await client.close();await transport.close();})();},
  };
  client.onclose=()=>{connection.closed=true;onClosed();};
  client.onerror=()=>{onClosed();};
  for(const method of ['notifications/tools/list_changed','notifications/resources/list_changed'])client.setNotificationHandler(method,()=>onChanged());
  const abort=()=>{void connection.close().catch(()=>{});};signal?.addEventListener('abort',abort,{once:true});
  try{await client.connect(transport,{signal,timeout});checkSignal(signal);connection.pid=transport.pid;return connection;}
  catch(error){await connection.close().catch(()=>{});throw error;}
  finally{signal?.removeEventListener('abort',abort);}
}

export async function discover(connection,{signal,timeout=15000,maxPages=32,maxItems=1024}={}){
  const capabilities=connection.client?.getServerCapabilities?.()??{tools:{},resources:{}};
  async function pages(method,key,enabled){
    if(!enabled)return [];const result=[],seen=new Set();let cursor;
    for(let n=0;n<maxPages;n++){
      checkSignal(signal);const page=await connection.rawRequest(method,cursor===undefined?{}:{cursor},{signal,timeout});
      if(!page||!Array.isArray(page[key])||JSON.stringify(page).length>4*1024*1024)throw fail('CATALOG','MCP 目录格式无效或过大。');
      result.push(...page[key]);if(result.length>maxItems)throw fail('CATALOG','MCP 目录超过上限。');
      cursor=page.nextCursor;if(cursor===undefined)return result;
      if(typeof cursor!=='string'||seen.has(cursor))throw fail('CATALOG','MCP 分页游标无效。');seen.add(cursor);
    }throw fail('CATALOG','MCP 目录分页超过上限。');
  }
  const [tools,resources,templates]=await Promise.all([pages('tools/list','tools',!!capabilities.tools),pages('resources/list','resources',!!capabilities.resources),pages('resources/templates/list','resourceTemplates',!!capabilities.resources)]);
  const names=new Set();for(const t of tools){if(!t||typeof t.name!=='string'||!/^[-A-Za-z0-9_.]{1,128}$/.test(t.name)||names.has(t.name)||!t.inputSchema||t.inputSchema.type!=='object')throw fail('CATALOG','MCP 工具目录包含无效名称、重复或 schema。');names.add(t.name);}
  const uris=new Set();for(const r of resources){if(typeof r.uri!=='string'||uris.has(r.uri))throw fail('CATALOG','MCP 资源目录无效。');uris.add(r.uri);}
  for(const t of templates)if(typeof t.uriTemplate!=='string')throw fail('CATALOG','MCP 资源模板目录无效。');
  const instructions=connection.client?.getInstructions?.()??'';
  if(typeof instructions!=='string'||instructions.length>256*1024)throw fail('CATALOG','MCP instructions 无效。');
  return freeze({tools,resources,templates,instructions});
}
