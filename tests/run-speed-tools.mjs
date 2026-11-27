// Real FS/ToolRuntime/SpillStore fixture, never a replacement Web server.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
const runtime=process.argv[2],repo=process.cwd();
const packageRoot=process.argv[3]??path.join(repo,'bundles/search-index');
const home=await fs.mkdtemp(path.join(os.tmpdir(),'oolong-speed-fixture-'));
const oldHome=process.env.DSH_HOME;process.env.DSH_HOME=home;
const hooks=registerHooks({resolve(specifier,context,next){if(specifier.startsWith('@deepseek-ai/'))return next(specifier,{...context,parentURL:pathToFileURL(path.join(runtime,'node_modules/@deepseek-ai/dsh/package.json')).href});return next(specifier,context);}});
let ctx;
try{
  const {Context}=await import('@deepseek-ai/cordis');
  const {ToolRuntime}=await import('@deepseek-ai/dsh-tools');
  const {LocalFileSystem}=await import('@deepseek-ai/dsh-fs-local');
  const {LocalSpillStore}=await import('@deepseek-ai/dsh-spill-local');
  const {applyLogEvidenceTool,validateLogArgs}=await import(pathToFileURL(path.join(packageRoot,'lib/log-evidence.js')).href);
  const {applyEfficiency}=await import(pathToFileURL(path.join(packageRoot,'lib/efficiency.js')).href);
  const sections=[];ctx=new Context();ctx.provide('systemPrompt',{section:entry=>{sections.push(entry);},getSectionOrder:()=>1,tools(){}});
  ctx.provide('workingDirectory',{ensure:async()=>home});
  await ctx.plugin(ToolRuntime);
  // DSH 0.2.2-rc.5 moved execution behind a selected executor; the runtime alone
  // refuses to dispatch tools. Mount the shipped native executor.
  await ctx.plugin(await import('@deepseek-ai/dsh-tool-executor-native'));
  await ctx.plugin(LocalFileSystem);await ctx.plugin(LocalSpillStore,{root:path.join(home,'spill'),cleanupPeriodDays:0});
  applyLogEvidenceTool(ctx);applyEfficiency(ctx);
  const file=path.join(home,'ProjectH.log');
  const source=['opening header',
    '[2026.10.27-20.22.04:929][9] LogTemp: [TeleportFXSample] Stage=Sample Frame=200 Actor=Ripper_A X=1',
    '[2026.10.27-20.22.04:930][9] LogTemp: [TeleportFXSample] Stage=Sample Frame=201 Actor=Ripper_A X=2',
    '[2026.10.27-20.22.04:930][9] LogTemp: [TeleportMeshTrace] Stage=After Frame=201 Actor=Ripper_A X=3',
    '[2026.10.27-20.22.05:000][8] LogTemp: [TeleportFXSample] Stage=Sample Frame=201 Actor=Ripper_B X=4',
    'stack trace continuation',
    '[2026.10.27-20.22.06:000][8] LogTemp: [TeleportFXSample] Stage=Sample Frame=202 Actor=Ripper_A X=5'];
  await fs.writeFile(file,source.join('\r\n')+'\r\n');
  const exec={name:'log_evidence',callId:'fixture-log',signal:new AbortController().signal,agent:{session:{header:{id:'fixture',cwd:home}}}};
  const args={file_path:file,start:'2026-10-27T20:22:04.930',end:'2026-10-27T20:22:05.000',contains:['TeleportFXSample','TeleportMeshTrace'],objects:['Actor=Ripper_A'],group_by:['Frame','Actor'],sample_limit:2};
  const result=await ctx.tools.execute({...exec,arguments:args});assert.equal(result.isError,false,result.error?.message);
  assert.equal(result.value.matchedLines,2);assert.equal(result.value.sourceChanged,false);assert.equal(result.value.reportComplete,true);
  assert.ok(result.value.inlineBytes<=16384);
  const selected=await fs.readFile(result.value.reportPath,'utf8');assert.ok(selected.includes('3: [2026.10.27-20.22.04:930]'));assert.ok(selected.includes('4: [2026.10.27-20.22.04:930]'));
  assert.ok(!selected.includes('Actor=Ripper_B'));assert.ok(!selected.includes('X=5'));
  assert.equal(sections[0].text({scope:undefined}).includes('log_evidence'),true);
  assert.throws(()=>validateLogArgs({file_path:file}),/time bound or literal selector/);
  assert.throws(()=>validateLogArgs({...args,start:'2026-02-30T00:00:00.000'}));
  const missing=await ctx.tools.execute({...exec,arguments:{...args,file_path:path.join(home,'missing.log')}});assert.equal(missing.isError,true);
  const cancelled=new AbortController();cancelled.abort(new Error('cancelled fixture'));
  assert.equal((await ctx.tools.execute({...exec,signal:cancelled.signal,arguments:args})).isError,true);
  // Mutating access remains guarded: evidence extraction is read-only through
  // the real filesystem seam. No generic bulk-edit wrapper is introduced.
  const big=path.join(home,'large.log');
  await fs.writeFile(big,Array.from({length:12000},(_,i)=>`[2026.10.27-20.22.04:930] Frame=1 needle ${'x'.repeat(900)} ${i}`).join('\n'));
  const bigResult=await ctx.tools.execute({...exec,arguments:{file_path:big,contains:['needle'],sample_limit:2}});
  assert.equal(bigResult.isError,false);assert.equal(bigResult.value.matchedLines,12000);assert.equal(bigResult.value.reportComplete,false);
  assert.ok(bigResult.value.text.includes('exceeded 8 MiB'));assert.ok(bigResult.value.inlineBytes<=16384);
  const seam=ctx.fs,originalStat=seam.stat;let calls=0;
  seam.stat=async function(...values){const info=await originalStat.apply(this,values);return ++calls===2?{...info,version:'changed-fixture'}:info;};
  try{
    const changed=await ctx.tools.execute({...exec,arguments:args});assert.equal(changed.isError,false);assert.equal(changed.value.sourceChanged,true);
    assert.equal(changed.value.reportComplete,false);assert.ok(changed.value.text.includes('source changed'));
  }finally{seam.stat=originalStat;}
  assert.equal(validateLogArgs({...args,start:'2026.10.27-20.22.04:930'}).start,'2026-10-27T20:22:04.930');
  console.log('PASS speed fixture: real FS/ToolRuntime, literal window/object counts, source ranges, full spill, missing file, cancellation, changing-source warning and report budgets');
  if(process.argv.includes('--reference-log')){
    const log=process.argv[process.argv.indexOf('--reference-log')+1];
    const before=await fs.stat(log);const start=Date.now();
    const referenceArgs={file_path:log,start:'2026-10-27T20:21:52.273',end:'2026-10-27T20:22:26.339',contains:['[TeleportFXSample]','[TeleportMeshTrace]','Teleport ok'],group_by:['Frame'],sample_limit:6};
    const reference=await ctx.tools.execute({...exec,arguments:referenceArgs});assert.equal(reference.isError,false,reference.error?.message);
    const after=await fs.stat(log);assert.equal(before.mtimeMs,after.mtimeMs);assert.equal(before.size,after.size);
    const v=reference.value;const report=v.reportPath?await fs.readFile(v.reportPath,'utf8'):'';
    const output={source:log,sourceBytes:before.size,ms:Date.now()-start,summaryBytes:v.inlineBytes,matchedLines:v.matchedLines,scannedLines:v.scannedLines,
      reportBytes:Buffer.byteLength(report,'utf8'),reportComplete:v.reportComplete,sourceChanged:v.sourceChanged,matchesIncomplete:v.matchesIncomplete,
      sampleCount:(report.match(/Stage=Sample\b/g)??[]).length,callbackCount:(report.match(/Stage=Callback\b/g)??[]).length,spawnReturnCount:(report.match(/Stage=SpawnReturn\b/g)??[]).length,text:v.text};
    console.log('REFERENCE_EVIDENCE',JSON.stringify(output));
    if(process.argv.includes('--metrics-out'))await fs.writeFile(process.argv[process.argv.indexOf('--metrics-out')+1],JSON.stringify(output,null,2)+'\n');
  }
}finally{await ctx?.fiber.dispose();hooks.deregister();if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;await fs.rm(home,{recursive:true,force:true});}
