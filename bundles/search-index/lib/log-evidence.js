import {defineTool} from '@deepseek-ai/dsh-tools';
import {summarizeLog,parseTimestamp,formatLogSummary} from './log-core.js';
import {saveFullResult} from './results.js';

const MAX_SCAN_BYTES=256*1024*1024;
const MAX_REPORT_BYTES=8*1024*1024;
const MAX_INLINE_BYTES=16384;
function strings(value,label,max=12){
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>max||value.some(v=>typeof v!=='string'||!v.trim()||v.length>256||/[\r\n\0]/.test(v)))throw new Error(`${label} must contain at most ${max} non-empty fixed strings (max 256 chars each)`);
  return [...new Set(value)];
}
export function validateLogArgs(args){
  if(typeof args.file_path!=='string'||!args.file_path.trim())throw new Error('file_path must be non-empty');
  const bounds={};
  for(const key of ['start','end'])if(args[key]!==undefined){
    bounds[key]=parseTimestamp(args[key])??parseTimestamp(`[${args[key]}]`);
    if(bounds[key]===null)throw new Error(`${key} must be a valid UE timestamp or ISO log-wall timestamp without a timezone suffix`);
  }
  if(bounds.start&&bounds.end&&bounds.start>bounds.end)throw new Error('start must not be after end');
  const contains=strings(args.contains,'contains'),objects=strings(args.objects,'objects'),groupBy=strings(args.group_by,'group_by',3);
  if(!args.start&&!args.end&&!contains.length&&!objects.length)throw new Error('Provide a time bound or literal selector; unfiltered whole logs are not evidence summaries');
  if(args.sample_limit!==undefined&&(!Number.isInteger(args.sample_limit)||args.sample_limit<1||args.sample_limit>20))throw new Error('sample_limit must be an integer from 1 to 20');
  if(groupBy.some(k=>!/^[_A-Za-z][_A-Za-z0-9]{0,31}$/.test(k)))throw new Error('group_by must name explicit scalar fields such as Frame, Actor, Owner or Uin');
  return {start:bounds.start,end:bounds.end,contains,objects,groupBy:groupBy.length?groupBy:['Frame'],sampleLimit:args.sample_limit??8,sampleMaxChars:500,groupLimit:20};
}

export function applyLogEvidenceTool(ctx){
  ctx.tools.register(defineTool({
    name:'log_evidence',
    description:'Extract a bounded, source-line-traceable evidence summary from one UTF-8 log: log-wall time window, literal event/object selectors, counts, explicit-field groups and first/last examples. Prefer this over repeatedly feeding huge grep outputs to the model. No inferred root cause, actor alias or cross-group causality. Complete selected lines are saved when spill storage is available and within the report budget; excluded/unknown timestamps and caps are reported.',
    parameters:{
      file_path:{type:'string',required:true,description:'Log file path, resolved by the same filesystem backend as read.'},
      start:{type:'string',description:'Inclusive start in the LOG\'S wall time: 2026-10-27T20:22:04.930 or 2026.10.27-20.22.04:930. No Z/UTC/offset conversion.'},
      end:{type:'string',description:'Inclusive end in the same log-wall timestamp format. Omit for no upper bound.'},
      contains:{type:'array',items:{type:'string'},description:'Up to 12 case-sensitive literal event/text selectors; ANY matches. Not regex.'},
      objects:{type:'array',items:{type:'string'},description:'Up to 12 literal Actor/Uin/object selectors; ANY matches. AND with contains when both lists are supplied; no alias inference.'},
      group_by:{type:'array',items:{type:'string'},description:'Up to 3 explicitly printed field names, e.g. Frame and Actor. Default Frame. UE bracketed thread counter is NOT inferred as Frame.'},
      sample_limit:{type:'number',description:'Number of first/last examples, 1–20; default 8. Samples alone are not negative proof.'},
    },
    timeoutMs:60000,
    isConcurrencySafe:()=>true,
    output:{schema:{type:'object',additionalProperties:false,properties:{
      path:{type:'string',required:true},text:{type:'string',required:true},sourceChanged:{type:'boolean',required:true},
      matchedLines:{type:'number',required:true},scannedLines:{type:'number',required:true},inlineBytes:{type:'number',required:true},
      reportPath:{type:'string'},reportComplete:{type:'boolean',required:true},matchesIncomplete:{type:'boolean',required:true},
    }},render:(_args,value)=>[{type:'text',text:value.text}]},
    async execute(args,exec){
      const options=validateLogArgs(args);
      const cwd=exec.agent?await ctx.workingDirectory.ensure(exec.agent,exec.signal):undefined;
      const target=await ctx.fs.resolve(args.file_path,{...(cwd?{cwd}:{}),signal:exec.signal});
      const before=await ctx.fs.stat(target,exec.signal);
      if(!before||before.type!=='file')throw new Error('Log evidence requires an existing regular file');
      if(before.size>MAX_SCAN_BYTES)throw new Error(`Log exceeds ${MAX_SCAN_BYTES} byte scan budget; select a smaller log snapshot first`);
      let bytes=0;
      async function* bounded(){for await(const chunk of await ctx.fs.streamText(target,exec.signal)){
        exec.signal?.throwIfAborted();bytes+=Buffer.byteLength(chunk,'utf8');
        if(bytes>MAX_SCAN_BYTES)throw new Error('Log stream exceeded scan budget; no partial summary returned');
        yield chunk;
      }}
      let reportBytes=0,reportParts=[],reportOverflow=false;
      const summary=await summarizeLog(bounded(),{...options,signal:exec.signal,onMatch:record=>{
        if(reportOverflow)return;
        const line=`${record.line}: ${record.text}\n`;
        reportBytes+=Buffer.byteLength(line,'utf8');
        if(reportBytes>MAX_REPORT_BYTES){reportOverflow=true;reportParts=[];}else reportParts.push(line);
      }});
      const after=await ctx.fs.stat(target,exec.signal);
      const sourceChanged=!after||after.version!==before.version;
      // Observe only an unchanged version. Never make a partial/changing read
      // a new permission to mutate a newer file.
      if(!sourceChanged)ctx.emit('fs/observed',target,{kind:'present',version:before.version},exec);
      const display=ctx.fs.processPath(target);
      let spill;
      if(!reportOverflow&&summary.matchedLines>0&&!summary.matchesIncomplete&&!sourceChanged){
        spill=await saveFullResult(ctx,exec,'log-evidence.txt',`Source: ${display}\nVersion: ${before.version}\nWindow is log-wall time; source line numbers retained.\n\n`+reportParts.join(''));
      }
      const limits=[];
      if(sourceChanged)limits.push('WARNING: source changed while reading. Counts refer to this scan, not a stable snapshot; repeat from a copied log before drawing conclusions.');
      if(summary.matchesIncomplete)limits.push('WARNING: overlong lines were skipped; absence of selected events is not established.');
      if(reportOverflow)limits.push('Full selected report exceeded 8 MiB and was not saved. Narrow the time/object selectors; no partial report is labelled complete.');
      else if(spill)limits.push(`Complete selected lines: ${spill.locator}. ${spill.retrievalHint}`);
      else if(summary.matchedLines>0)limits.push('Complete selected report not saved (missing/failed spill backend or unstable/incomplete source). Source line references and samples remain available.');
      let text=`Source: ${display}\nWindow (log-wall time, inclusive): ${options.start??'unbounded'} .. ${options.end??'unbounded'}\n`+
        formatLogSummary(summary)+'\n'+limits.join('\n');
      if(Buffer.byteLength(text,'utf8')>MAX_INLINE_BYTES){
        const full=await saveFullResult(ctx,exec,'log-summary.txt',text);
        text=`Source: ${display}\nScanned: ${summary.scannedLines}; matched: ${summary.matchedLines}. Summary exceeded 16 KiB; narrow selectors. `+
          (full?`Full summary: ${full.locator}. ${full.retrievalHint}`:'Full summary could not be saved.')+'\n'+limits.join('\n');
      }
      return {path:display,text,matchedLines:summary.matchedLines,scannedLines:summary.scannedLines,sourceChanged,inlineBytes:Buffer.byteLength(text,'utf8'),
        reportComplete:!!spill,...(spill?{reportPath:String(spill.locator)}:{}),matchesIncomplete:summary.matchesIncomplete};
    },
  }));
}
