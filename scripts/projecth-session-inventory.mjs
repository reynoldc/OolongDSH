// Read-only session inventory. Output contains timing metadata, not request
// credentials or full model headers. One compressed session is decoded at a time.
import fs from 'node:fs';
import path from 'node:path';
import {decodeSession} from './session-zstd.mjs';
const [root,out]=process.argv.slice(2);
fs.mkdirSync(out,{recursive:true});
const sessions=[];
let sampleWritten=false;
for(const dir of fs.readdirSync(root,{withFileTypes:true})) {
  if(!dir.isDirectory())continue;
  const folder=path.join(root,dir.name);
  const file=['session.v4.jsonl.zstd','session.jsonl.zstd'].map(name=>path.join(folder,name)).find(fs.existsSync);
  if(!file)continue;
  try {
    const {text,frames}=decodeSession(fs.readFileSync(file));
    const rows=text.split('\n').filter(Boolean).map(line=>JSON.parse(line));
    const header=rows[0];const types={};
    for(const row of rows)types[row.type]=(types[row.type]??0)+1;
    const times=rows.flatMap(row=>[row.ts,row.timestamp,row.time,row.createdAt].filter(v=>typeof v==='number'));
    const firstUser=rows.find(row=>/user/.test(row.type)&&row.data);
    const messages=rows.filter(row=>/message/.test(row.type));
    sessions.push({folder:dir.name,file,header,frames,eventCount:rows.length,types,firstTime:times.length?Math.min(...times):header.createdAt,
      lastTime:times.length?Math.max(...times):header.createdAt,bytes:fs.statSync(file).size,modifiedAt:fs.statSync(file).mtime.toISOString()});
    if(!sampleWritten && rows.length>100) {
      const seen=new Set();const examples=[];
      for(const row of rows) {
        if(seen.has(row.type)||/request\/header|request\/body/.test(row.type))continue;
        seen.add(row.type);
        examples.push({type:row.type,keys:Object.keys(row),seq:row.seq,time:row.timestamp??row.ts??row.time,
          data:JSON.stringify(row.data??row).slice(0,2400)});
      }
      fs.writeFileSync(path.join(out,'event-shapes.json'),JSON.stringify(examples,null,2));sampleWritten=true;
    }
  } catch(error) {sessions.push({folder:dir.name,file,error:error.message});}
}
sessions.sort((a,b)=>(b.lastTime??0)-(a.lastTime??0));
fs.writeFileSync(path.join(out,'inventory.json'),JSON.stringify(sessions,null,2));
console.log(JSON.stringify({sessions:sessions.length,errors:sessions.filter(s=>s.error),latest:sessions.slice(0,15).map(s=>({id:s.folder,createdAt:s.header?.createdAt,header:s.header,eventCount:s.eventCount,lastTime:s.lastTime,modifiedAt:s.modifiedAt}))},null,2));
