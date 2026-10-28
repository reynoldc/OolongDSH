import fs from 'node:fs';
import path from 'node:path';
import {decodeSession} from './session-zstd.mjs';
const [inventoryPath,out]=process.argv.slice(2);
fs.mkdirSync(out,{recursive:true});
const inventory=JSON.parse(fs.readFileSync(inventoryPath,'utf8'));
const cutoff=Date.parse('2026-10-24T00:00:00+08:00');
const textOf=content=>(content??[]).filter(b=>b.type==='text').map(b=>b.text).join('\n');
const clean=text=>String(text??'').replace(/(?:sk-|Bearer\s+)[A-Za-z0-9._-]{12,}/g,'[REDACTED]');
function union(intervals){const sorted=intervals.filter(i=>i[1]>=i[0]).sort((a,b)=>a[0]-b[0]);let total=0,start,end;for(const [a,b]of sorted){if(start===undefined){start=a;end=b;}else if(a>end){total+=end-start;start=a;end=b;}else end=Math.max(end,b);}return total+(start===undefined?0:end-start);}
const summary=[];
for(const item of inventory){
  if(item.error||item.lastTime<cutoff)continue;
  const {text}=decodeSession(fs.readFileSync(item.file));const rows=text.split('\n').filter(Boolean).map(JSON.parse);
  const calls=new Map(),tools=[],steps=new Map(),requests=[],turns=[],users=[],notes=[],jobs=[];
  let openTurn;
  for(const row of rows){const d=row.data??{},time=row.time;
    if(row.type==='session/title')item.title=d.title;
    if(row.type==='user/message')users.push({time,seq:row.seq,source:d.source,content:clean(textOf(d.content)).slice(0,10000)});
    if(row.type==='turn/start'){openTurn={turn:d.turn,start:time};turns.push(openTurn);}
    if(row.type==='turn/end'){const t=turns.findLast(t=>t.turn===d.turn&&t.end===undefined);if(t){t.end=time;t.reason=d.reason;}}
    if(row.type==='step/start')steps.set(`${d.turn}/${d.step}`,{start:time,turn:d.turn,step:d.step});
    if(row.type==='assistant/message'){
      const s=steps.get(`${d.turn}/${d.step}`);
      if(s){s.response=time;requests.push({start:s.start,end:time,ms:time-s.start,turn:d.turn,step:d.step,model:d.message?.source?.model,
        usage:d.usage,outputChars:(d.message?.content??[]).reduce((n,b)=>n+(b.text?.length??b.arguments?.length??0),0),
        streamFirst:d.stream?.find(e=>e.time)?.time,streamLast:d.stream?.findLast(e=>e.time)?.time});}
      const content=clean(textOf(d.message?.content));if(content)notes.push({time,seq:row.seq,turn:d.turn,step:d.step,content:content.slice(0,12000)});
    }
    if(row.type==='tool/call'){
      let args;try{args=typeof d.arguments==='string'?JSON.parse(d.arguments):d.arguments;}catch{args={raw:clean(d.arguments)};}
      calls.set(d.callId,{id:d.callId,name:d.name,start:time,seq:row.seq,turn:d.turn,step:d.step,args});
    }
    if(row.type==='tool/result'){
      const message=d.message??{};const id=message.toolCallId??message.source?.callId;
      const call=calls.get(id);if(!call)continue;
      const result=clean(textOf(message.content));
      tools.push({...call,end:time,ms:time-call.start,isError:message.isError??d.isError??false,result:result.slice(0,12000)});
      calls.delete(id);
    }
    if(['job/registered','job/settled','subagent/catalog','compaction/start','compaction/end','llm/retry','llm/retry-started','assistant/attempt'].includes(row.type))
      jobs.push({type:row.type,time,seq:row.seq,data:d});
  }
  for(const t of turns){t.end??=item.lastTime;t.ms=t.end-t.start;}
  const recent=turns.filter(t=>t.end>=cutoff);
  const selected=tool=>tool.start>=cutoff;
  const rtools=tools.filter(selected),req=requests.filter(r=>r.start>=cutoff);
  const stats={};for(const t of rtools){const s=stats[t.name]??={count:0,ms:0,maxMs:0};s.count++;s.ms+=t.ms;s.maxMs=Math.max(s.maxMs,t.ms);}
  const doc={id:item.folder,header:item.header,title:item.title,file:item.file,users,notes,tools,requests,turns,jobs,unmatched:[...calls.values()]};
  fs.writeFileSync(path.join(out,item.folder+'.json'),JSON.stringify(doc,null,2));
  summary.push({id:item.folder,parent:item.header.parentSession,title:item.title,createdAt:item.header.createdAt,lastTime:item.lastTime,
    root:!item.header.parentSession,turns:recent.map(t=>({turn:t.turn,start:t.start,end:t.end,ms:t.ms,reason:t.reason})),
    activeMs:union(recent.map(t=>[Math.max(t.start,cutoff),t.end])),requestCount:req.length,requestMs:union(req.map(r=>[r.start,r.end])),
    toolsCount:rtools.length,toolSumMs:rtools.reduce((n,t)=>n+t.ms,0),toolUnionMs:union(rtools.map(t=>[t.start,t.end])),
    toolStats:stats,userFirst:users.find(u=>u.source?.kind==='user')?.content.slice(0,600),
    topTools:[...rtools].sort((a,b)=>b.ms-a.ms).slice(0,8).map(t=>({name:t.name,ms:t.ms,start:t.start,args:t.args,seq:t.seq})),
    unmatched:calls.size});
}
summary.sort((a,b)=>b.lastTime-a.lastTime);
fs.writeFileSync(path.join(out,'summary.json'),JSON.stringify(summary,null,2));
console.log(JSON.stringify(summary.filter(s=>s.root).map(s=>({id:s.id,title:s.title,activeMin:s.activeMs/60000,requestMin:s.requestMs/60000,toolMin:s.toolUnionMs/60000,requests:s.requestCount,tools:s.toolsCount,lastTime:s.lastTime,user:s.userFirst?.slice(0,220)})),null,2));
