import fs from 'node:fs';
import path from 'node:path';
import {decodeSession} from './session-zstd.mjs';
const [inventoryFile,out]=process.argv.slice(2);
const ids=new Set(['session-66e80454-ad24-45be-8741-ea7624bc0084','session-c35930f1-5c11-4049-a69a-3168282e7f09','session-0ae4f3d1-2452-4a18-9bd6-9092a902f914','session-e41b290f-44ff-4695-9e23-d65b97623e96']);
const inventory=JSON.parse(fs.readFileSync(inventoryFile,'utf8'));
const cutoff=Date.parse('2026-10-26T00:00:00+08:00');
const textOf=content=>(content??[]).filter(b=>b.type==='text').map(b=>b.text).join('\n');
const result=[];
for(const entry of inventory.filter(s=>ids.has(s.folder))){
  const rows=decodeSession(fs.readFileSync(entry.file)).text.split('\n').filter(Boolean).map(JSON.parse);
  const calls=new Map(),outputs=[],growth=[];let prev;
  for(const row of rows){const d=row.data??{};
    if(row.type==='tool/call')calls.set(d.callId,d);
    if(row.type==='tool/result'&&row.time>=cutoff){const call=calls.get(d.message?.toolCallId);const text=textOf(d.message?.content);
      outputs.push({seq:row.seq,time:row.time,name:call?.name,args:call?.arguments,chars:text.length,preview:text.slice(0,250)});
    }
    if(row.type==='assistant/message'&&row.time>=cutoff){const context=(d.usage?.inputTokens??0)+(d.usage?.cacheReadTokens??0);
      if(prev&&context-prev.context>10000)growth.push({turn:d.turn,step:d.step,time:row.time,previousContext:prev.context,context,delta:context-prev.context,
        precedingOutputs:outputs.filter(o=>o.time>=prev.time&&o.time<row.time).map(o=>({seq:o.seq,name:o.name,chars:o.chars,args:o.args}))});
      prev={time:row.time,context};
    }
  }
  outputs.sort((a,b)=>b.chars-a.chars);
  result.push({id:entry.folder,topOutputs:outputs.slice(0,15),growth});
}
fs.writeFileSync(out,JSON.stringify(result,null,2));console.log(JSON.stringify(result.map(r=>({id:r.id,topOutputs:r.topOutputs.slice(0,5),growth:r.growth})),null,2));
