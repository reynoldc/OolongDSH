import fs from 'node:fs';
import path from 'node:path';
const [dir,out]=process.argv.slice(2);
const start=Date.parse('2026-10-26T00:00:00+08:00');
const excluded=new Set(['session-fa3fa22e-60ce-4e71-839e-2878130e2db3','session-fc9d5a5a-ada6-419e-9093-3506a2442586','session-0f3d150c-ce8c-4796-a656-b9b914261f35']);
const sum=values=>values.reduce((a,b)=>a+b,0);
function union(items){let result=0,lastStart,lastEnd;for(const [a,b]of items.filter(i=>i[1]>=i[0]).sort((a,b)=>a[0]-b[0])){if(lastStart===undefined){lastStart=a;lastEnd=b;}else if(a>lastEnd){result+=lastEnd-lastStart;lastStart=a;lastEnd=b;}else lastEnd=Math.max(lastEnd,b);}return result+(lastStart===undefined?0:lastEnd-lastStart);}
function quantile(values,q){if(!values.length)return 0;const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.floor(q*(sorted.length-1))];}
const roots=[];const children=[];
for(const name of fs.readdirSync(dir)){
  if(!name.endsWith('.json')||name==='summary.json')continue;
  const session=JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));
  if(excluded.has(session.id))continue;
  const turns=session.turns.filter(t=>t.end>=start);
  if(!turns.length)continue;
  const tools=session.tools.filter(t=>t.start>=start),requests=session.requests.filter(r=>r.start>=start);
  const allFiles={};const byName={};const classification={};
  for(const t of tools){const n=byName[t.name]??={count:0,sumMs:0,maxMs:0};n.count++;n.sumMs+=t.ms;n.maxMs=Math.max(n.maxMs,t.ms);
    const file=t.args?.file_path;if(t.name==='read'&&file)allFiles[file]=(allFiles[file]??0)+1;
    const command=t.args?.command??'';
    const category=t.name==='pwsh'&&/Start-Sleep|sleep\s+\d+/i.test(command)?'sleep':
      ['subagent','subagent_fork','list_agents','send_message','interrupt_agent','wait_agents'].includes(t.name)?'delegation-control':
      t.name==='pwsh'&&/Build\.bat|UnrealBuildTool|UBT|MSBuild|UnrealEditor(?:\.exe)?|ue_t3d_export/i.test(command)?'build/editor':
      ['glob','grep'].includes(t.name)?'search':
      ['read','read_image'].includes(t.name)?'read':
      ['write','edit'].includes(t.name)?'write/edit':t.name==='ask_user_question'?'human-confirmation':'other';
    const cat=classification[category]??={count:0,sumMs:0,intervals:[]};cat.count++;cat.sumMs+=t.ms;cat.intervals.push([t.start,t.end]);
  }
  for(const value of Object.values(classification)){value.unionMs=union(value.intervals);delete value.intervals;}
  const groups={};for(const req of requests){const model=groups[req.model??'unknown']??={count:0,ms:0,input:0,cache:0,output:0};model.count++;model.ms+=req.ms;model.input+=req.usage?.inputTokens??0;model.cache+=req.usage?.cacheReadTokens??0;model.output+=req.usage?.outputTokens??0;}
  const record={id:session.id,title:session.title,parent:session.header.parentSession,startTime:Math.min(...turns.map(t=>Math.max(t.start,start))),endTime:Math.max(...turns.map(t=>t.end)),
    activeMs:union(turns.map(t=>[Math.max(t.start,start),t.end])),requestMs:union(requests.map(r=>[r.start,r.end])),toolsMs:union(tools.map(t=>[t.start,t.end])),
    requests:requests.length,requestMedian:quantile(requests.map(r=>r.ms),0.5),requestP90:quantile(requests.map(r=>r.ms),0.9),
    requestContextMedian:quantile(requests.map(r=>(r.usage?.inputTokens??0)+(r.usage?.cacheReadTokens??0)),0.5),
    cacheFraction:sum(requests.map(r=>r.usage?.cacheReadTokens??0))/Math.max(1,sum(requests.map(r=>(r.usage?.inputTokens??0)+(r.usage?.cacheReadTokens??0)))),
    tools:tools.length,byName,classification,modelGroups:groups,
    readsByFile:Object.entries(allFiles).sort((a,b)=>b[1]-a[1]).slice(0,12),
    bigRequests:[...requests].sort((a,b)=>b.ms-a.ms).slice(0,6),
    slowTools:[...tools].sort((a,b)=>b.ms-a.ms).slice(0,8).map(t=>({time:t.start,ms:t.ms,name:t.name,args:t.args,seq:t.seq,result:t.result.slice(0,700)})),
    turns:turns.map(t=>{const localtools=tools.filter(call=>call.turn===t.turn);const localreq=requests.filter(r=>r.turn===t.turn);return {...t,activeMs:t.end-Math.max(t.start,start),requests:localreq.length,requestMs:sum(localreq.map(r=>r.ms)),toolUnionMs:union(localtools.map(c=>[c.start,c.end])),
      input:session.users.filter(u=>u.time<=t.start&&t.start-u.time<1000).map(u=>u.content.slice(0,250)),
      final:session.notes.filter(n=>n.turn===t.turn).at(-1)?.content.slice(0,500)};})};
  (session.header.parentSession?children:roots).push(record);
}
roots.sort((a,b)=>b.endTime-a.endTime);children.sort((a,b)=>b.endTime-a.endTime);
const aggregate={activeMs:sum(roots.map(r=>r.activeMs)),requestMs:sum(roots.map(r=>r.requestMs)),toolsMs:sum(roots.map(r=>r.toolsMs)),requests:sum(roots.map(r=>r.requests)),tools:sum(roots.map(r=>r.tools))};
fs.writeFileSync(out,JSON.stringify({windowStart:start,aggregate,roots,children},null,2));
console.log(JSON.stringify({aggregate,roots:roots.map(r=>({id:r.id,title:r.title,activeMin:r.activeMs/60000,requestMin:r.requestMs/60000,toolsMin:r.toolsMs/60000,requests:r.requests,tools:r.tools,requestMedianSec:r.requestMedian/1000,requestP90Sec:r.requestP90/1000,medianContext:r.requestContextMedian,cacheFraction:r.cacheFraction,modelGroups:r.modelGroups,classification:r.classification}))},null,2));
