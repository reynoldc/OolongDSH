import {Service,Fiber,EventsService} from '@deepseek-ai/cordis';
import {EntryGroup} from '@deepseek-ai/cordis-plugin-loader';
import AgentPreset from '@deepseek-ai/dsh-agent-preset';
import cordisPackage from '@deepseek-ai/cordis/package.json' with {type:'json'};
import loaderPackage from '@deepseek-ai/cordis-plugin-loader/package.json' with {type:'json'};
import presetPackage from '@deepseek-ai/dsh-agent-preset/package.json' with {type:'json'};

const GATE='oolongPresetTransform';
const ENTRY='preset-standard';
const PRESET_MODULE='@deepseek-ai/dsh-agent-preset';
const SEARCH_ID='tool-fs-search';
const OFFICIAL_SEARCH='@deepseek-ai/dsh-tool-fs-search';
const LOCAL_SEARCH='@local/dsh-search-index';
const record=value=>value!==null && typeof value==='object' && !Array.isArray(value)
  && [Object.prototype,null].includes(Object.getPrototypeOf(value));
const declaresGate=inject=>Array.isArray(inject) ? inject.includes(GATE)
  : record(inject) && Object.hasOwn(inject,GATE);
// A Fiber is a class instance carrying a Loader entry and its runtime; a raw
// plugin config is a plain record and has neither.
const isFiber=value=>value!==null && typeof value==='object' && 'entry' in value && 'runtime' in value;

/**
 * Host-plane gate for the FIRST activation of the shipped standard preset.
 * Add `inject: [oolongPresetTransform]` to the top-level preset-standard row;
 * adding it to config would not establish the Loader dependency barrier.
 *
 * Verified against two DSH lines:
 * - 0.2.1-rc.3 (Cordis 4.0.5 / Loader 1.0.6): Fiber._resolveConfig dispatches
 *   internal/config with the Fiber as `this` and the candidate as the first
 *   argument.
 * - 0.2.2-rc.5 (Cordis 4.1.0 / Loader 1.1.0): Fiber.resolveConfig dispatches
 *   internal/config with the Fiber as the first argument and no `this` binding.
 * Both dispatch a synchronous waterfall whose listener receives (fiber-or-raw,
 * next), calls next() WITHOUT arguments, and returns a whole config rather than
 * an effect/disposer/Promise.
 * - The Loader's inner listener preserves expressions for EntryGroup plugins,
 *   including AgentPreset, so disabled/!!js child options stay unevaluated.
 *
 * No persistence, loader.update(), restart(), or agentPresets.register() calls.
 * Compatibility failures are loud but fail-open: preserve the original preset
 * and expose status.applied=false for a settled-host installation preflight.
 * The gate remains ready so a custom/unsupported standard preset is not broken.
 */
export default class OolongPresetTransform extends Service {
  static inject=['loader'];
  #status=Object.freeze({applied:false,reason:'Waiting for preset-standard internal/config'});
  #blockedReason;

  constructor(ctx){
    super(ctx,GATE);
    // Cordis reads service accessors through a shadow receiver. Bind the getter
    // lexically, rather than accessing a private field on that proxy receiver.
    // Read this snapshot only after the Host Loader settles.
    Object.defineProperty(this,'status',{enumerable:true,get:()=>this.#status});
    // Allow-listed lines: DSH 0.2.1-rc.3 (Cordis 4.0.5 / Loader 1.0.6 / preset 0.2.1-rc.*)
    // and DSH 0.2.2-rc.5 (Cordis 4.1.0 / Loader 1.1.0 / preset 0.2.2-rc.*).
    // Anything else is blocked (fail-open); the structural checks below still apply.
    const allowed=[
      [cordisPackage,['4.0.5','4.1.0']],
      [loaderPackage,['1.0.6','1.1.0']],
      [presetPackage,['0.2.1-rc.','0.2.2-rc.']],
    ];
    const matches=(version,list)=>list.some(v=>v.endsWith('.')?String(version).startsWith(v):version===v);
    const mismatch=allowed.filter(([pkg,list])=>!matches(pkg.version,list));
    if(mismatch.length){
      this.#blockedReason='Unsupported runtime: '+mismatch.map(([pkg,list])=>
        `${pkg.name}@${pkg.version}; expected ${list.map(v=>v.endsWith('.')?v+'*':v).join(' | ')}`).join(', ');
    }else if(!(typeof Fiber?.prototype?._resolveConfig==='function'
      || typeof Fiber?.prototype?.resolveConfig==='function')
      || typeof EventsService?.prototype?.waterfall!=='function'
      || typeof ctx.loader?.entries!=='function'
      || typeof AgentPreset!=='function'
      || AgentPreset[EntryGroup.key]!==true
      || !AgentPreset.Config?.dict?.plugins){
      this.#blockedReason='Unsupported Cordis/Loader/AgentPreset internal/config contract';
    }
    if(this.#blockedReason)this.#report(false,this.#blockedReason);
    else{
      try{this.#checkInitialEntry(ctx.loader);}
      catch(error){
        this.#blockedReason=`Cannot inspect initial Loader entries: ${String(error?.message??error)}`;
        this.#report(false,this.#blockedReason);
      }
    }

    const service=this;
    ctx.on('internal/config',function(first,next){
      // Cordis 4.0.x dispatches (rawConfig, next) with the Fiber as `this`;
      // 4.1.x dispatches (fiber, next) with no `this` binding. Take the Fiber
      // from whichever position the running line uses and keep the raw
      // candidate only for the shape guard below.
      const fiber=isFiber(this)?this:isFiber(first)?first:undefined;
      const rawConfig=fiber===this?first:fiber?.entry?.options?.config;
      // Cordis owns the continuation: never pass a replacement argument or
      // swallow a real Loader/other-listener error. Transform its final value.
      const config=next();
      const entry=fiber?.entry;
      if(!fiber || !entry || fiber.parent?.fiber?.entry===entry)return config;
      if(entry.options?.id!==ENTRY)return config;
      if(service.#blockedReason){service.#report(false,service.#blockedReason);return config;}
      if(entry.options.name!==PRESET_MODULE || fiber.runtime?.callback!==AgentPreset){
        service.#report(false,`Baseline module mismatch for ${ENTRY}: expected ${PRESET_MODULE}`);
        return config;
      }
      if(!declaresGate(entry.options.inject) || !record(fiber.inject) || !Object.hasOwn(fiber.inject,GATE)){
        service.#report(false,`Missing top-level ${ENTRY}.inject: [${GATE}]; initial ordering is not guaranteed`);
        return config;
      }
      if(!record(rawConfig) || rawConfig.id!=='standard' || !record(config) || config.id!=='standard'){
        service.#report(false,`Baseline config id mismatch for ${ENTRY}: expected standard`);
        return config;
      }
      if(!Array.isArray(config.plugins)){
        service.#report(false,`Baseline ${ENTRY} config.plugins is not an array`);
        return config;
      }
      const matches=config.plugins.filter(row=>row?.id===SEARCH_ID);
      if(matches.length!==1){
        service.#report(false,`Baseline standard requires exactly one ${SEARCH_ID} row; found ${matches.length}`);
        return config;
      }
      const row=matches[0];
      if(!record(row)){
        service.#report(false,`Baseline ${ENTRY}/${SEARCH_ID} is not a plugin record`);
        return config;
      }
      if(row.name===LOCAL_SEARCH){
        service.#report(true,`${ENTRY}/${SEARCH_ID} already uses ${LOCAL_SEARCH}`);
        return config;
      }
      if(row.name!==OFFICIAL_SEARCH){
        service.#report(false,`Custom search module retained for ${ENTRY}/${SEARCH_ID}: ${String(row.name)}`);
        return config;
      }
      if(row.config!=null && (!record(row.config)
        || Reflect.ownKeys(row.config).some(key=>key!=='sampleOverCapGlobResults'))){
        service.#report(false,`Unknown official search config retained for ${ENTRY}/${SEARCH_ID}; only sampleOverCapGlobResults is supported`);
        return config;
      }
      const replacement={...row,name:LOCAL_SEARCH};
      // Only the known official config is discarded, never arbitrary user
      // settings. Local defaults supply glob+grep+management. In particular,
      // keep disabled (including a !!js node), inject, isolate and other rows.
      delete replacement.config;
      service.#report(true,`Replaced ${ENTRY}/${SEARCH_ID} with ${LOCAL_SEARCH}`);
      return {...config,plugins:config.plugins.map(plugin=>plugin===row ? replacement : plugin)};
    },{global:true,prepend:true});
  }

  #report(applied,reason){
    const changed=this.#status.applied!==applied || this.#status.reason!==reason;
    this.#status=Object.freeze({applied,reason});
    if(!applied && changed)this.ctx.logger.warn(`[${GATE}] ${reason}; standard config left unchanged`);
  }

  #checkInitialEntry(loader){
    const entries=[...loader.entries()].filter(entry=>entry.options?.id===ENTRY
      || entry.options?.name===PRESET_MODULE && entry.options?.config?.id==='standard');
    if(entries.length!==1 || entries[0].options.id!==ENTRY){
      this.#report(false,`Baseline ${ENTRY} entry missing, renamed, or ambiguous`);
      return;
    }
    const entry=entries[0];
    // A correctly gated fiber may already have been imported, but its state is
    // still 0 (pending dependencies). Never retrofit an activating/loaded one.
    // Do not treat a defined `config` as evidence of activation: Cordis 4.1.x
    // stores the raw plugin input on the fiber at creation, before activation.
    if(entry.fiber && (entry.fiber.state!==0 || entry.fiber.inertia!==undefined)){
      this.#blockedReason=`${ENTRY} was already activating or loaded before ${GATE}; reload the Host with the top-level gate, not the preset`;
      this.#report(false,this.#blockedReason);
    }else if(!declaresGate(entry.options.inject)){
      this.#report(false,`Missing top-level ${ENTRY}.inject: [${GATE}]; initial ordering is not guaranteed`);
    }
  }
}
