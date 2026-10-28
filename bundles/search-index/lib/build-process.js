import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {StringDecoder} from 'node:string_decoder';
import {toPosix} from './pattern.js';

/** Stream bytes with backpressure; never decode partial UTF-8 chunks. */
export async function capturePaths({binary,argv,file,cwd,signal,subprocess,maxBytes=512*1024*1024}) {
  signal?.throwIfAborted();
  let handle;
  let child;
  let stderr='';
  const controller=new AbortController();
  const combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  let done;
  let stream;
  let finish;
  if (subprocess) {
    handle=subprocess.spawn({argv:[binary,...argv],cwd,stdio:{stdin:'ignore',stdout:'pipe',stderr:{maxBytes:8192}},graceMs:3000,signal:combined});
    stream=handle.stdout;
    done=handle.done;
    finish=async()=>{await handle.terminate();await handle.waitForExit();};
  } else {
    child=spawn(binary,argv,{cwd,stdio:['ignore','pipe','pipe'],windowsHide:true,signal:combined});
    stream=child.stdout;
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString('utf8')).slice(-8192);});
    done=new Promise((resolve,reject)=>{
      let error;
      child.once('error',e=>{error=e;});
      child.once('close',(exitCode,exitSignal)=>error?reject(error):resolve({exitCode,signal:exitSignal}));
    });
    finish=async()=>{if(child.exitCode===null)child.kill();await done.catch(()=>{});};
  }
  let bytes=0,rows=0,last=10;
  const decoder=new StringDecoder('utf8');
  const normalizer=new Transform({
    transform(chunk,_encoding,callback) {
      bytes+=chunk.length;
      if(bytes>maxBytes){callback(new Error(`Index output exceeded ${maxBytes} bytes`));return;}
      for(const byte of chunk)if(byte===10)rows++;
      if(chunk.length)last=chunk[chunk.length-1];
      callback(null,toPosix(decoder.write(chunk)));
    },
    flush(callback){callback(null,toPosix(decoder.end()));},
  });
  // Attach both rejection handlers immediately: process and IO can fail in
  // either order. Abandoning an unhandled done promise crashes the Host.
  const streaming=pipeline(stream,normalizer,createWriteStream(file,{flags:'wx'}),{signal:combined});
  streaming.catch(()=>{});
  try {
    const [outcome]=await Promise.all([done,streaming]);
    combined.throwIfAborted();
    if(subprocess)stderr=handle.collected.stderr?.readFrom(0)?.text??'';
    if(outcome.signal!==null || ![0,1].includes(outcome.exitCode))
      throw new Error(`ripgrep build failed (exit ${outcome.exitCode}, signal ${outcome.signal}): ${stderr.trim()}`);
    if(!bytes && outcome.exitCode===0)rows=0;
    else if(last!==10)rows++;
    return {rows,bytes};
  } catch(error) {
    controller.abort(error);
    throw error;
  } finally {await finish();await streaming.catch(()=>{});}
}
