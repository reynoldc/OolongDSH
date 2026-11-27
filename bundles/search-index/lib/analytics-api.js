import {TypertRemoteService,Remote,RemoteError} from '@deepseek-ai/dsh-typert-protocol';
import {z} from 'zod';
import {rootKey} from './root-policy.js';
import {outsideDirectoryStatus} from './outside-directories.js';

export const PACKAGE='@local/dsh-search-index/analytics';
export const ReadRequest=z.strictObject({sessionId:z.string().min(1).max(256).refine(value=>!/[/\\\x00-\x1f]/.test(value),'Invalid session identity'),limit:z.number().int().min(1).max(200).optional()});
export function descriptors(){return [{id:`${PACKAGE}#searchIndexAnalytics/read`,namespace:'searchIndexAnalytics',service:'searchIndexAnalytics',method:'read',invocation:{kind:'direct'},
  parameters:[{name:'request',wire:'request',source:'json',codec:{mode:'strict',typeSymbol:`${PACKAGE}#ReadRequest`,create:()=>ReadRequest}}],
  result:{mode:'strict',typeSymbol:`${PACKAGE}#View`,create:()=>z.json()},cancellation:{parameter:'signal'}}];}

/** Read-only owner endpoint. Session/path data is never public or authenticated-by-id alone. */
export class SearchIndexAnalytics extends TypertRemoteService{
  static inject=['searchIndexAnalyticsStore','typert'];
  constructor(ctx){
    super(ctx,'searchIndexAnalytics');
    Remote(this.read,{kind:'method',name:'read',private:false,static:false,addInitializer:initialize=>initialize.call(this)});
    ctx.typert.register({package:PACKAGE,face:'host',model:{},schemas:[],invocations:descriptors()});
  }
  async read(input,signal){
    // A new extension namespace is not automatically part of built-in session
    // grants. The gateway denies unsupported non-owner actions; this second
    // check also protects direct service invocation even with a permissive
    // remoteAccess fixture. Missing principal is NOT implicitly an owner.
    if(this.ctx.invocation?.peer?.principal?.kind!=='owner')throw new RemoteError('gateway/forbidden','Search-index session statistics are available only to the deployment owner.');
    const request=ReadRequest.safeParse(input);
    if(!request.success)throw new RemoteError('gateway/bad-request','Invalid search-index analytics request.',{issues:request.error.issues});
    signal?.throwIfAborted();
    const view=await this.ctx.searchIndexAnalyticsStore.read(request.data.sessionId,request.data.limit??200,signal);
    signal?.throwIfAborted();
    // Older injected stores have no retained-window aggregation. Do not infer it
    // from a possibly paginated records list, or make old fixtures depend on new
    // services. Optional fields are published together or not at all.
    const {outsideDirectories,outsideDirectoriesTruncated,...legacy}=view;
    const index=this.ctx.get('searchIndex'),policies=this.ctx.get('searchIndexPolicies');
    if(!Array.isArray(outsideDirectories)||typeof outsideDirectoriesTruncated!=='boolean'||!index?.rootsFor||!index?.excludesFor)return legacy;
    const current=new Map();
    const rows=outsideDirectories.map(row=>{
      const key=rootKey(row.workspace);
      if(!current.has(key)){
        const roots=index.rootsFor(row.workspace),saved=policies?.get(row.workspace);
        current.set(key,{roots,excludes:index.excludesFor(row.workspace),extraRoots:saved?.policy?.extraRoots??index.policyFor?.(row.workspace)?.extraRoots??roots.slice(1),revision:saved?.revision??0});
      }
      const policy=current.get(key);
      return {workspace:row.workspace,path:row.path,calls:row.calls,durationMs:row.durationMs,timedCalls:row.timedCalls,lastAt:row.lastAt,
        revision:policy.revision,status:outsideDirectoryStatus({...policy,workspace:row.workspace,path:row.path})};
    });
    return {...legacy,outsideDirectories:rows,outsideDirectoriesTruncated};
  }
}
export default SearchIndexAnalytics;
