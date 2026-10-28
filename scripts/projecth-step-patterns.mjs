import fs from 'node:fs';
import path from 'node:path';
const [dir,out]=process.argv.slice(2);
const ids=['session-66e80454-ad24-45be-8741-ea7624bc0084','session-fcf6ade1-19b1-42c4-8983-4547fd2028b8','session-c35930f1-5c11-4049-a69a-3168282e7f09','session-0ae4f3d1-2452-4a18-9bd6-9092a902f914','session-e41b290f-44ff-4695-9e23-d65b97623e96'];
const cutoff=Date.parse('2026-10-26T00:00:00+08:00');
const result=[];
for(const id of ids){
  const s=JSON.parse(fs.readFileSync(path.join(dir,id+'.json'),'utf8'));
  const counts={},small=[];const byPhase={};
  for(const req of s.requests.filter(r=>r.start>=cutoff)){
    const tools=s.tools.filter(t=>t.turn===req.turn&&t.step===req.step),names=tools.map(t=>t.name);
    counts[tools.length]=(counts[tools.length]??0)+1;
    const docwrites=tools.filter(t=>['write','edit'].includes(t.name)&&/\.agent[\\/]/.test(t.args?.file_path??''));
    const phase=docwrites.length?'document-write-step':tools.some(t=>['write','edit'].includes(t.name))?'code-edit-step':
      tools.length===0?'answer/commentary-only':tools.every(t=>['read','grep','glob'].includes(t.name))?'read/search-only':
      tools.some(t=>t.name==='subagent'||t.name==='send_message'||t.name==='wait_agents')?'delegation-step':'other';
    const entry=byPhase[phase]??={count:0,requestMs:0,output:0};entry.count++;entry.requestMs+=req.ms;entry.output+=req.usage?.outputTokens??0;
    if(tools.length===1&&['read','glob','grep'].includes(tools[0].name))small.push({turn:req.turn,step:req.step,requestMs:req.ms,toolMs:tools[0].ms,name:tools[0].name,args:tools[0].args,seq:tools[0].seq});
  }
  const failed=s.tools.filter(t=>t.start>=cutoff&&(/\[exit code: [1-9]\]|error|cannot|could not/i.test(t.result)||t.isError));
  result.push({id,title:s.title,batchSizes:counts,byPhase,singleReadSearch:small.length,singleReadSearchMs:small.reduce((n,s)=>n+s.requestMs,0),singleExamples:small.slice(0,16),
    documentEdits:s.tools.filter(t=>t.start>=cutoff&&['write','edit'].includes(t.name)&&/\.agent[\\/]/.test(t.args?.file_path??'')).map(t=>({seq:t.seq,turn:t.turn,step:t.step,file:t.args.file_path,ms:t.ms})),
    suspectFailures:failed.map(t=>({seq:t.seq,name:t.name,ms:t.ms,args:t.args,result:t.result.slice(0,300)})).slice(0,20)});
}
fs.writeFileSync(out,JSON.stringify(result,null,2));console.log(JSON.stringify(result.map(r=>({id:r.id,title:r.title,batchSizes:r.batchSizes,byPhase:r.byPhase,singleReadSearch:r.singleReadSearch,singleReadSearchMin:r.singleReadSearchMs/60000,docEdits:r.documentEdits.length})),null,2));
