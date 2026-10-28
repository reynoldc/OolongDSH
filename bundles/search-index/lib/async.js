/** Caller cancellation never cancels somebody else's shared operation. */
export function waitFor(promise, signal) {
  signal?.throwIfAborted();
  if (!signal) return promise;
  return new Promise((resolve,reject)=>{
    const abort=()=>{cleanup();reject(signal.reason??new Error('Operation cancelled'));};
    const cleanup=()=>signal.removeEventListener('abort',abort);
    signal.addEventListener('abort',abort,{once:true});
    promise.then(value=>{cleanup();resolve(value);},error=>{cleanup();reject(error);});
  });
}

const queues=new Map();
/** Serialise all build/clear operations for a workspace within this process. */
export async function serialize(key, operation, signal) {
  const previous=queues.get(key)??Promise.resolve();
  let release;
  const lock=new Promise(resolve=>{release=resolve;});
  const tail=previous.catch(()=>{}).then(()=>lock);
  queues.set(key,tail);
  try {
    await waitFor(previous.catch(()=>{}),signal);
    signal?.throwIfAborted();
    return await operation();
  } finally {
    release();
    if(queues.get(key)===tail) tail.finally(()=>{if(queues.get(key)===tail)queues.delete(key);});
  }
}
