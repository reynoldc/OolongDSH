import fs from 'node:fs';
import path from 'node:path';
const [dir,out]=process.argv.slice(2);
const ids=['session-66e80454-ad24-45be-8741-ea7624bc0084','session-fcf6ade1-19b1-42c4-8983-4547fd2028b8','session-c35930f1-5c11-4049-a69a-3168282e7f09','session-0ae4f3d1-2452-4a18-9bd6-9092a902f914','session-e41b290f-44ff-4695-9e23-d65b97623e96'];
const cutoff=Date.parse('2026-10-26T00:00:00+08:00');
const intervalUnion=items=>{let start,end,total=0;for(const[a,b]of items.sort((a,b)=>a[0]-b[0])){if(start===undefined){start=a;end=b;}else if(a>end){total+=end-start;start=a;end=b;}else end=Math.max(end,b);}return total+(start===undefined?0:end-start);};
const rootIntervals=[],requests=[],tools=[],tables=[],extras=[];
for(const id of ids){
  const s=JSON.parse(fs.readFileSync(path.join(dir,id+'.json'),'utf8'));
  const turns=s.turns.filter(t=>t.end>=cutoff).map(t=>[Math.max(t.start,cutoff),t.end]);rootIntervals.push(...turns);
  const r=s.requests.filter(r=>r.start>=cutoff).map(r=>[r.start,r.end]);requests.push(...r);
  const t=s.tools.filter(t=>t.start>=cutoff).map(t=>[t.start,t.end]);tools.push(...t);
  const manual=[];let compaction;
  for(const job of s.jobs.filter(j=>j.time>=cutoff)){
    if(job.type==='compaction/start')compaction=job;
    if(job.type==='compaction/end'&&compaction){const pair={seq:compaction.seq,start:compaction.time,end:job.time,ms:job.time-compaction.time,insideTurn:turns.some(t=>compaction.time>=t[0]&&job.time<=t[1])};manual.push(pair);if(!pair.insideTurn)extras.push([pair.start,pair.end]);compaction=undefined;}
  }
  tables.push({id,title:s.title,activeMs:intervalUnion(turns),requestMs:intervalUnion(r),toolMs:intervalUnion(t),compactions:manual,
    dates:turns.map(([a,b])=>({start:new Date(a).toISOString(),end:new Date(b).toISOString()}))});
}
const bounds=rootIntervals.flatMap(i=>i).concat(requests.flatMap(i=>i),tools.flatMap(i=>i)).sort((a,b)=>a-b);
let modelOnly=0,toolOnly=0,both=0,residual=0,active=0;
for(let i=1;i<bounds.length;i++){
  const a=bounds[i-1],b=bounds[i];if(a===b)continue;const mid=(a+b)/2;
  if(!rootIntervals.some(([x,y])=>mid>=x&&mid<y))continue;
  active+=b-a;const hasReq=requests.some(([x,y])=>mid>=x&&mid<y),hasTool=tools.some(([x,y])=>mid>=x&&mid<y);
  if(hasReq&&hasTool)both+=b-a;else if(hasReq)modelOnly+=b-a;else if(hasTool)toolOnly+=b-a;else residual+=b-a;
}
const result={tables,aggregate:{activeMs:active,modelOnlyMs:modelOnly,toolOnlyMs:toolOnly,overlapMs:both,residualMs:residual,
  perTaskSumMs:tables.reduce((n,t)=>n+t.activeMs,0),independentManualCompactionMs:intervalUnion(extras)}};
fs.writeFileSync(out,JSON.stringify(result,null,2));console.log(JSON.stringify(result.aggregate,null,2));
