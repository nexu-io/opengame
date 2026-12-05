/**
 * Universal zero-reload WebAudio & BGM remix runtime injected into quick-remix game HTML.
 *
 * Works across all three template audio architectures without editing template bundles:
 *   1. WebAudio oscillator templates (`gold-miner`, `tile-stack`, 13 built-in HTML templates):
 *      - Morphs oscillator waveforms & quantizes frequencies into the active pack's scale + filter.
 *      - Detects passive unprompted oscillator BGM buses (e.g. `tile-stack`'s `musicGain`) and
 *        ducks them cleanly when replaced by a pack's melody or an uploaded/AI BGM track.
 *   2. Pre-recorded `.mp3`/`.wav`/`.ogg` Cocos/Phaser templates (`bus-queue-sort`, `screw-puzzle`,
 *      `block-blast`, `knit-yarn-unravel`, `parking-jam-hero`):
 *      - Mutes looping / long (>= 8 s) BGM `AudioBufferSourceNode`s and DOM `<audio>` elements
 *        while a replacement BGM is active, restoring them smoothly on `original`.
 *      - Resynthesizes short SFX buffers into distinct, unmistakable procedural pack cues
 *        (guzheng pluck, 8-bit square blip, synthwave sweep, music-box bell, hollow woodfish tap)
 *        keyed deterministically by buffer duration/length so every action keeps a unique sound.
 *   3. Silent templates with no bundled audio files (`arrow-out-3d`, `3d-mahjong`):
 *      - Plays the pack's ambient BGM melody and a subtle pack-styled tactile cue on pointer taps
 *        whenever the game emits no native sound node within 35 ms.
 *
 * Autoplay & audio-health safe: never creates or resumes an AudioContext prior to a user gesture
 * (or the game's own running AudioContext), reuses the game's AudioContext whenever present, and
 * chains strictly upstream of Studio's `audioBridge` / `audioGuard` master mute & volume control.
 */

import {
  ORIGINAL_SOUND_ID,
  normalizeSoundId,
  serializedAudioPackRecipes,
  type BuiltInSoundPackId,
} from './game-audio-packs.ts';

export type RemixAudioRuntimeConfig = {
  soundId: BuiltInSoundPackId;
  /** Game-relative audio file path (e.g. `remix-assets/bgm-abc.mp3`) or `data:audio/...` URL. */
  bgm?: string;
  /**
   * Explicit BGM override:
   * - `undefined` (`auto`): matches the game's original audio structure — replaces BGM only when the
   *   template itself plays looping background music, or when a custom/AI `bgm` track is set.
   * - `true`: always play preset synth BGM (or custom `bgm`).
   * - `false`: SFX only (mute preset synth BGM and custom `bgm`).
   */
  bgmEnabled?: boolean;
};

function escapeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Builds the inline `<script data-om-remix-audio="1">` tag.
 * When `defaultConfig` is passed and `?omRemixHost=1` is NOT in the URL (standalone / share / export),
 * the config activates automatically on first user gesture. When `?omRemixHost=1` is present, Studio
 * controls audio live via `og-audio` postMessages.
 */
export function buildRemixAudioScript(defaultConfig?: RemixAudioRuntimeConfig | null): string {
  const recipes = serializedAudioPackRecipes();
  const initial = defaultConfig
    ? {
        soundId: normalizeSoundId(defaultConfig.soundId),
        ...(defaultConfig.bgm ? { bgm: defaultConfig.bgm } : {}),
        ...(typeof defaultConfig.bgmEnabled === 'boolean' ? { bgmEnabled: defaultConfig.bgmEnabled } : {}),
      }
    : null;

  return `<script data-om-remix-audio="1">(function(){
if(window.__OM_REMIX_AUDIO__)return;
window.__OM_REMIX_AUDIO__=true;

var RECIPES=${escapeInlineJson(recipes)};
var INITIAL=${escapeInlineJson(initial)};
var isHost=false;
try{
  var s=window.location&&typeof window.location.search==="string"?window.location.search:"";
  if(s&&typeof URLSearchParams==="function")isHost=new URLSearchParams(s).get("omRemixHost")==="1";
}catch(_){}

var state={
  soundId:(!isHost&&INITIAL&&INITIAL.soundId)?INITIAL.soundId:"${ORIGINAL_SOUND_ID}",
  bgm:(!isHost&&INITIAL&&typeof INITIAL.bgm==="string")?INITIAL.bgm:"",
  // null = auto (follow template's original audio structure), true = force BGM on, false = SFX only
  bgmEnabled:(!isHost&&INITIAL&&typeof INITIAL.bgmEnabled==="boolean")?INITIAL.bgmEnabled:null,
  origBgmDetected:false,
  paused:false,
  unlocked:false
};

function markOrigBgmDetected(){
  if(state.origBgmDetected)return;
  state.origBgmDetected=true;
  try{
    if(window.parent&&window.parent!==window){
      window.parent.postMessage({type:"om:remix-audio-structure",hasOrigBgm:true},"*");
    }
  }catch(_){}
  syncBgm();
}

function activeRecipe(){
  return state.soundId&&state.soundId!=="${ORIGINAL_SOUND_ID}"?RECIPES[state.soundId]||null:null;
}

function effectiveBgmOn(){
  if(state.bgmEnabled===false)return false;
  if(state.bgm)return true;
  if(state.bgmEnabled===true)return Boolean(activeRecipe());
  // Auto mode: strictly follow the game's original structure (only play preset BGM if the game has BGM).
  return Boolean(activeRecipe()&&state.origBgmDetected);
}

function shouldReplaceBgm(){
  return effectiveBgmOn();
}

function quantizeHz(raw,recipe){
  var hz=Number(raw);
  if(!recipe||!Number.isFinite(hz)||hz<=25)return raw;
  var scaled=hz*(recipe.pitchRatio||1);
  if(scaled<55)scaled=55;
  if(scaled>4200)scaled=4200;
  var midi=69+12*(Math.log(scaled/440)/Math.LN2);
  var oct=Math.floor(midi/12);
  var pc=((midi%12)+12)%12;
  var scale=recipe.scale;
  var best=scale[0];
  var bestDist=99;
  for(var i=0;i<scale.length;i++){
    var d=Math.abs(scale[i]-pc);
    var wrap=Math.min(d,12-d);
    if(wrap<bestDist){bestDist=wrap;best=scale[i];}
  }
  var snapped=oct*12+best;
  return 440*Math.pow(2,(snapped-69)/12);
}

var chains=new WeakMap();
var bgmBuses=new WeakMap();
var trackedContexts=[];
var ownNodes=new WeakSet();
var primaryCtx=null;
var fallbackCtx=null;
var internalNode=false;

// Track native game audio activity so templates with real SFX never get synthetic fallback taps.
var lastGestureAt=0;
var lastNativeSfxAt=0;
var gameEverEmittedSfx=false;
var tapCueTimer=null;
var tapCounter=0;

// Track passive unprompted oscillator-based BGM gain nodes (e.g. tile-stack's musicGain) so we can
// duck the game's original looping melody cleanly when a new BGM plays, and restore it on original.
var subBusSet=new WeakSet();
var passiveOscHits=new WeakMap();
var passiveOscGains=[];
var passiveOscGainSet=new WeakSet();
var oscGainTarget=new WeakMap();

// Track active looping/long AudioBufferSourceNode BGM gates & short SFX gates (Cocos/Phaser .mp3).
var activeBufBgm=[];
var bufMeta=new WeakMap();

// Track external DOM <audio> looping BGM elements (excluding our own bgmAudioEl).
var externalAudioEls=[];
var externalAudioSet=new WeakSet();
var externalAudioOrigMuted=new WeakMap();
var bgmAudioEl=null;

var AudioNodeProto=typeof AudioNode!=="undefined"?AudioNode.prototype:null;
var prevConnect=AudioNodeProto?AudioNodeProto.connect:null;
var prevDisconnect=AudioNodeProto?AudioNodeProto.disconnect:null;

function applyChain(chain){
  if(!chain)return;
  var r=activeRecipe();
  var ctx=chain.ctx;
  try{
    var t=ctx.currentTime||0;
    if(!r){
      chain.filter.type="allpass";
      if(chain.gain.gain.setTargetAtTime)chain.gain.gain.setTargetAtTime(1,t,0.015);
      else chain.gain.gain.value=1;
      return;
    }
    chain.filter.type=r.filterType||"allpass";
    chain.filter.frequency.value=r.filterFreq||2000;
    chain.filter.Q.value=r.filterQ||0.7;
    if(r.filterType==="highshelf"&&typeof r.filterGainDb==="number"){
      chain.filter.gain.value=r.filterGainDb;
    }
    var g=typeof r.gainScale==="number"?r.gainScale:1;
    if(chain.gain.gain.setTargetAtTime)chain.gain.gain.setTargetAtTime(g,t,0.015);
    else chain.gain.gain.value=g;
  }catch(_){}
}

function ensureChain(ctx){
  if(!ctx||!prevConnect)return null;
  var existing=chains.get(ctx);
  if(existing)return existing;
  try{
    var dest=ctx.destination;
    if(!dest)return null;
    internalNode=true;
    var filter=ctx.createBiquadFilter();
    var gain=ctx.createGain();
    internalNode=false;
    ownNodes.add(filter);
    ownNodes.add(gain);
    prevConnect.call(filter,gain);
    prevConnect.call(gain,dest);
    var entry={ctx:ctx,dest:dest,filter:filter,gain:gain};
    chains.set(ctx,entry);
    trackedContexts.push(entry);
    if(!primaryCtx&&ctx!==fallbackCtx)primaryCtx=ctx;
    applyChain(entry);
    return entry;
  }catch(_){internalNode=false;return null;}
}

function ensureSynthBgmBus(ctx,recipe){
  if(!ctx||!prevConnect)return null;
  var bus=bgmBuses.get(ctx);
  try{
    if(!bus){
      internalNode=true;
      var filter=ctx.createBiquadFilter();
      var gain=ctx.createGain();
      internalNode=false;
      ownNodes.add(filter);
      ownNodes.add(gain);
      filter.type="lowpass";
      filter.Q.value=0.8;
      gain.gain.value=1;
      prevConnect.call(filter,gain);
      prevConnect.call(gain,ctx.destination);
      bus={ctx:ctx,filter:filter,gain:gain};
      bgmBuses.set(ctx,bus);
    }
    bus.filter.frequency.value=(recipe&&recipe.bgmFilterHz)?recipe.bgmFilterHz:2400;
    return bus.filter;
  }catch(_){internalNode=false;return null;}
}

function syncDucking(){
  var muteOrigBgm=shouldReplaceBgm();
  for(var i=activeBufBgm.length-1;i>=0;i--){
    var item=activeBufBgm[i];
    if(!item||item.ended||!item.ctx||item.ctx.state==="closed"){
      activeBufBgm.splice(i,1);
      continue;
    }
    try{
      var t=item.ctx.currentTime||0;
      var target=muteOrigBgm?0:1;
      if(item.gate.gain.setTargetAtTime)item.gate.gain.setTargetAtTime(target,t,0.025);
      else item.gate.gain.value=target;
    }catch(_){}
  }
  for(var j=passiveOscGains.length-1;j>=0;j--){
    var pg=passiveOscGains[j];
    if(!pg||!pg.ctx||pg.ctx.state==="closed"){
      passiveOscGains.splice(j,1);
      continue;
    }
    try{
      var pt=pg.ctx.currentTime||0;
      var val=muteOrigBgm?0:pg.origVal;
      if(pg.node.gain.setTargetAtTime)pg.node.gain.setTargetAtTime(val,pt,0.03);
      else pg.node.gain.value=val;
    }catch(_){}
  }
  for(var k=externalAudioEls.length-1;k>=0;k--){
    var el=externalAudioEls[k];
    if(!el||el===bgmAudioEl){externalAudioEls.splice(k,1);continue;}
    try{
      var isBgmEl=Boolean(el.loop||(Number.isFinite(el.duration)&&el.duration>=8));
      if(!isBgmEl)continue;
      if(muteOrigBgm){
        if(!externalAudioOrigMuted.has(el))externalAudioOrigMuted.set(el,Boolean(el.muted));
        el.muted=true;
      }else if(externalAudioOrigMuted.has(el)){
        el.muted=Boolean(externalAudioOrigMuted.get(el));
        externalAudioOrigMuted.delete(el);
      }
    }catch(_){}
  }
}

function updateAllChains(){
  for(var i=trackedContexts.length-1;i>=0;i--){
    var entry=trackedContexts[i];
    if(!entry||!entry.ctx||entry.ctx.state==="closed"){
      trackedContexts.splice(i,1);
      continue;
    }
    applyChain(entry);
  }
  syncDucking();
}

function recordPassiveBus(node){
  if(!node||!node.gain||!node.context||ownNodes.has(node))return;
  var now=Date.now();
  var isSubBus=subBusSet.has(node);
  // Click/key SFX fire synchronously (< 45 ms) after a user gesture; timer-driven BGM loops do not.
  var minGap=isSubBus?45:1400;
  if(lastGestureAt&&now-lastGestureAt<minGap)return;
  if(!isSubBus&&!lastGestureAt)return;
  var rec=passiveOscHits.get(node);
  if(!rec){rec=[];passiveOscHits.set(node,rec);}
  rec.push(now);
  while(rec.length&&now-rec[0]>5500)rec.shift();
  var needed=isSubBus?2:5;
  if(rec.length>=needed&&!passiveOscGainSet.has(node)){
    var curVal=typeof node.gain.value==="number"&&Number.isFinite(node.gain.value)?node.gain.value:0.16;
    if(curVal>0&&curVal<=0.45){
      passiveOscGainSet.add(node);
      passiveOscGains.push({ctx:node.context,node:node,origVal:curVal});
      markOrigBgmDetected();
    }
  }
}

// --- Distinct procedural SFX cue synthesizer for MP3/WAV buffer replacement & silent 3D tap feedback ---
var lastCueAt=0;
function playPackSfxCue(ctx,recipe,durSec,seed,volScale){
  if(!ctx||ctx.state!=="running"||!recipe||state.paused||document.hidden)return;
  var nowMs=Date.now();
  if(nowMs-lastCueAt<38)return;
  lastCueAt=nowMs;
  var notes=recipe.sfxNotes&&recipe.sfxNotes.length?recipe.sfxNotes:[440,523.25,659.25,783.99];
  var idx=Math.abs(seed|0)%notes.length;
  var baseHz=notes[idx];
  var style=recipe.sfxStyle||"guofeng";
  var scale=typeof volScale==="number"?volScale:1;
  var isFanfare=durSec>=0.85&&durSec<8;
  var isMedium=durSec>=0.26&&durSec<0.85;
  var t=ctx.currentTime+0.005;

  function emitTone(hz,at,len,vol,wave,endHz,filterHz,filterQ,filterKind){
    try{
      internalNode=true;
      var o=ctx.createOscillator();
      var g=ctx.createGain();
      var f=filterHz?ctx.createBiquadFilter():null;
      internalNode=false;
      ownNodes.add(o);ownNodes.add(g);if(f)ownNodes.add(f);
      o.type=wave;
      o.frequency.setValueAtTime(Math.max(40,hz),at);
      if(endHz&&endHz>20)o.frequency.exponentialRampToValueAtTime(Math.max(25,endHz),at+len);
      if(recipe.detune)o.detune.value=recipe.detune;
      g.gain.setValueAtTime(0.0001,at);
      g.gain.linearRampToValueAtTime(Math.max(0.001,vol*scale),at+0.008);
      g.gain.exponentialRampToValueAtTime(0.0001,at+len);
      if(f){
        f.type=filterKind||"lowpass";
        f.frequency.value=filterHz;
        f.Q.value=filterQ||1.0;
        prevConnect.call(o,f);
        prevConnect.call(f,g);
      }else{
        prevConnect.call(o,g);
      }
      prevConnect.call(g,ctx.destination);
      o.start(at);
      o.stop(at+len+0.025);
    }catch(_){internalNode=false;}
  }

  if(isFanfare){
    var chord=[notes[0],notes[2%notes.length],notes[4%notes.length],notes[Math.min(notes.length-1,5)]];
    var fWave=style==="retro8bit"?"square":style==="cyber"?"sawtooth":style==="guofeng"?"triangle":"sine";
    var fVol=style==="retro8bit"||style==="cyber"?0.11:0.16;
    for(var c=0;c<chord.length;c++){
      emitTone(chord[c],t+c*0.085,0.28,fVol,fWave,style==="woodfish"?chord[c]*0.78:0,recipe.bgmFilterHz||2800,1.2,"lowpass");
    }
    return;
  }

  if(style==="woodfish"){
    // Hollow resonant temple woodblock "tok!" (pitch drop + narrow bandpass knock harmonic).
    var wHz=280+((idx%5)*38);
    emitTone(wHz*1.42,t,0.11,0.28,"sine",wHz*0.64,980,3.2,"lowpass");
    emitTone(wHz*2.35,t,0.045,0.12,"triangle",wHz*1.45,1400,4.5,"bandpass");
    if(isMedium)emitTone(wHz*1.65,t+0.09,0.14,0.2,"sine",wHz*0.78,1050,2.8,"lowpass");
  }else if(style==="retro8bit"){
    // Crisp NES chiptune square jump / coin blip.
    emitTone(baseHz,t,0.06,0.12,"square",baseHz*1.5,3200,0.7,"lowpass");
    if(isMedium)emitTone(baseHz*1.5,t+0.055,0.11,0.11,"square",baseHz*2,3400,0.7,"lowpass");
  }else if(style==="cyber"){
    // Punchy synthwave laser/resonant filter sweep + sub thump.
    emitTone(baseHz*1.6,t,0.12,0.13,"sawtooth",baseHz*0.52,1850,4.2,"lowpass");
    emitTone(baseHz*0.5,t,0.09,0.12,"sine",baseHz*0.28,0,0,"lowpass");
    if(isMedium)emitTone(baseHz*2,t+0.06,0.15,0.09,"sawtooth",baseHz*1.25,2400,3.5,"lowpass");
  }else if(style==="musicbox"){
    // Sparkling high-octave celesta/music-box bell + shimmer harmonic.
    emitTone(baseHz,t,0.26,0.16,"sine",0,0,0,"allpass");
    emitTone(baseHz*2,t,0.12,0.065,"sine",0,0,0,"allpass");
    if(isMedium)emitTone(notes[(idx+2)%notes.length],t+0.075,0.28,0.14,"sine",0,0,0,"allpass");
  }else{
    // Guofeng plucked guzheng / jade chime pentatonic note + warm fifth shimmer.
    emitTone(baseHz,t,0.24,0.19,"triangle",baseHz*0.992,2400,1.1,"lowpass");
    emitTone(baseHz*1.5,t+0.008,0.13,0.07,"sine",0,2800,0.8,"lowpass");
    if(isMedium)emitTone(notes[(idx+1)%notes.length],t+0.07,0.26,0.15,"triangle",0,2400,1.0,"lowpass");
  }
}

if(AudioNodeProto&&prevConnect){
  AudioNodeProto.connect=function(dest){
    try{
      if(this&&!ownNodes.has(this)){
        // Buffer source routing through per-source gate so we can cleanly mute looping .mp3 BGM or duck SFX.
        var bm=bufMeta.get(this);
        if(bm&&dest&&dest!==bm.gate){
          var bArgs=Array.prototype.slice.call(arguments);
          var bch=dest===this.context.destination?ensureChain(this.context):null;
          bArgs[0]=bch?bch.filter:dest;
          prevConnect.call(this,bm.gate);
          return prevConnect.apply(bm.gate,bArgs);
        }
        // Identify sub-bus GainNodes feeding a master GainNode (e.g. tile-stack's musicGain -> master).
        if(this.gain&&!oscGainTarget.has(this)&&dest&&dest.gain&&dest!==this.context.destination&&!ownNodes.has(dest)){
          subBusSet.add(this);
        }
        // Detect passive oscillator envelopes feeding a dedicated low-gain BGM bus (like tile-stack's musicGain).
        if(oscGainTarget.has(this)&&dest&&dest!==this.context.destination&&dest.gain){
          recordPassiveBus(dest);
        }
        if(dest&&this.context&&dest===this.context.destination){
          var ch=ensureChain(this.context);
          if(ch){
            var args=Array.prototype.slice.call(arguments);
            args[0]=ch.filter;
            return prevConnect.apply(this,args);
          }
        }
      }
    }catch(_){}
    return prevConnect.apply(this,arguments);
  };
}

if(AudioNodeProto&&prevDisconnect){
  AudioNodeProto.disconnect=function(dest){
    try{
      if(this&&!ownNodes.has(this)){
        var bm=bufMeta.get(this);
        if(bm){
          try{prevDisconnect.call(bm.gate);}catch(_){}
        }
        if(dest&&this.context&&dest===this.context.destination){
          var ch=chains.get(this.context);
          if(ch)return prevDisconnect.call(this,ch.filter);
        }
      }
    }catch(_){}
    return prevDisconnect.apply(this,arguments);
  };
}

var BaseCtxProto=typeof BaseAudioContext!=="undefined"?BaseAudioContext.prototype:(typeof AudioContext!=="undefined"?AudioContext.prototype:null);
if(BaseCtxProto&&typeof BaseCtxProto.createOscillator==="function"){
  var origCreateOsc=BaseCtxProto.createOscillator;
  BaseCtxProto.createOscillator=function(){
    var osc=origCreateOsc.apply(this,arguments);
    if(internalNode)return osc;
    if(this&&this!==fallbackCtx&&!primaryCtx&&typeof this.resume==="function"){
      primaryCtx=this;
      ensureChain(this);
    }
    lastNativeSfxAt=Date.now();
    gameEverEmittedSfx=true;
    // Remember the first GainNode this oscillator connects to so we can identify passive musicGain buses.
    var origOscConnect=osc.connect;
    osc.connect=function(dest){
      try{if(dest&&dest.gain&&!ownNodes.has(dest))oscGainTarget.set(dest,true);}catch(_){}
      return origOscConnect.apply(this,arguments);
    };
    var r=activeRecipe();
    if(!r)return osc;
    try{
      var oscProto=Object.getPrototypeOf(osc);
      var typeDesc=oscProto?Object.getOwnPropertyDescriptor(oscProto,"type"):null;
      if(typeDesc&&typeDesc.set&&typeDesc.get){
        typeDesc.set.call(osc,r.wave);
        Object.defineProperty(osc,"type",{
          configurable:true,
          get:function(){return typeDesc.get.call(osc);},
          set:function(v){
            var cur=activeRecipe();
            return typeDesc.set.call(osc,cur?cur.wave:v);
          }
        });
      }else{
        osc.type=r.wave;
      }
      if(r.detune&&osc.detune)osc.detune.value=r.detune;
      var fp=osc.frequency;
      if(fp){
        var ramped=false;
        var baseHz=0;
        var origSet=fp.setValueAtTime?fp.setValueAtTime.bind(fp):null;
        if(origSet){
          fp.setValueAtTime=function(v,t){
            var cur=activeRecipe();
            var q=cur?quantizeHz(v,cur):v;
            if(!baseHz)baseHz=q;
            return origSet(q,t);
          };
        }
        var origExp=fp.exponentialRampToValueAtTime?fp.exponentialRampToValueAtTime.bind(fp):null;
        if(origExp){
          fp.exponentialRampToValueAtTime=function(v,t){
            ramped=true;
            var cur=activeRecipe();
            var q=cur?Math.max(20,quantizeHz(v,cur)):v;
            return origExp(q,t);
          };
        }
        var origLin=fp.linearRampToValueAtTime?fp.linearRampToValueAtTime.bind(fp):null;
        if(origLin){
          fp.linearRampToValueAtTime=function(v,t){
            ramped=true;
            var cur=activeRecipe();
            return origLin(cur?quantizeHz(v,cur):v,t);
          };
        }
        var paramProto=Object.getPrototypeOf(fp);
        var valDesc=paramProto?Object.getOwnPropertyDescriptor(paramProto,"value"):null;
        if(valDesc&&valDesc.set&&valDesc.get){
          Object.defineProperty(fp,"value",{
            configurable:true,
            get:function(){return valDesc.get.call(fp);},
            set:function(v){
              var cur=activeRecipe();
              var q=cur?quantizeHz(v,cur):v;
              if(!baseHz)baseHz=q;
              return valDesc.set.call(fp,q);
            }
          });
        }
        if(r.pitchDrop&&typeof osc.start==="function"){
          var origStart=osc.start.bind(osc);
          osc.start=function(when){
            try{
              var cur=activeRecipe();
              if(cur&&cur.pitchDrop&&!ramped){
                var startT=typeof when==="number"&&Number.isFinite(when)?when:(osc.context.currentTime||0);
                var startHz=baseHz||(valDesc&&valDesc.get?valDesc.get.call(fp):440);
                if(origExp&&startHz>40){
                  origExp(Math.max(40,startHz*cur.pitchDrop),startT+0.075);
                }
              }
            }catch(_){}
            return origStart.apply(this,arguments);
          };
        }
      }
    }catch(_){}
    return osc;
  };
}

if(BaseCtxProto&&typeof BaseCtxProto.createBufferSource==="function"){
  var origCreateBuf=BaseCtxProto.createBufferSource;
  BaseCtxProto.createBufferSource=function(){
    var src=origCreateBuf.apply(this,arguments);
    if(internalNode)return src;
    var ctx=this;
    if(ctx&&ctx!==fallbackCtx&&!primaryCtx&&typeof ctx.resume==="function"){
      primaryCtx=ctx;
      ensureChain(ctx);
    }
    try{
      internalNode=true;
      var gate=ctx.createGain();
      internalNode=false;
      ownNodes.add(gate);
      var meta={ctx:ctx,gate:gate,ended:false,isBgm:false};
      bufMeta.set(src,meta);
      var origStart=src.start?src.start.bind(src):null;
      if(origStart){
        src.start=function(){
          try{
            var buf=src.buffer;
            var dur=buf&&typeof buf.duration==="number"&&Number.isFinite(buf.duration)?buf.duration:0;
            var isBgm=Boolean(src.loop||dur>=8);
            meta.isBgm=isBgm;
            if(isBgm){
              activeBufBgm.push(meta);
              src.addEventListener&&src.addEventListener("ended",function(){meta.ended=true;},{once:true});
              markOrigBgmDetected();
              gate.gain.value=shouldReplaceBgm()?0:1;
            }else if(dur>0.01){
              lastNativeSfxAt=Date.now();
              gameEverEmittedSfx=true;
              var r=activeRecipe();
              if(r){
                // Mute the original pre-recorded SFX buffer and synthesize a distinct cue in the pack's voice.
                gate.gain.value=0;
                var lenSeed=((buf&&buf.length)||1)^((Math.round(dur*1000))<<3);
                playPackSfxCue(ctx,r,dur,lenSeed,1);
              }else{
                gate.gain.value=1;
              }
            }
          }catch(_){}
          return origStart.apply(this,arguments);
        };
      }
    }catch(_){internalNode=false;}
    return src;
  };
}

// Track external DOM <audio> elements so looping game BGM files mute cleanly when replaced.
if(typeof HTMLMediaElement!=="undefined"&&HTMLMediaElement.prototype&&HTMLMediaElement.prototype.play){
  var origMediaPlay=HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play=function(){
    try{
      if(this&&this!==bgmAudioEl&&!externalAudioSet.has(this)&&this.tagName==="AUDIO"){
        externalAudioSet.add(this);
        externalAudioEls.push(this);
      }
      if(this&&this!==bgmAudioEl&&this.tagName==="AUDIO"){
        var isLoopEl=Boolean(this.loop||(Number.isFinite(this.duration)&&this.duration>=8));
        if(isLoopEl)markOrigBgmDetected();
        else syncDucking();
      }
    }catch(_){}
    return origMediaPlay.apply(this,arguments);
  };
}

// --- Ambient synth BGM (melody + warm bass accompaniment) & custom/AI uploaded BGM ---
var bgmTimer=null;
var bgmStep=0;
var bgmAudioSrc="";

function getBgmContext(){
  if(primaryCtx&&primaryCtx.state!=="closed")return primaryCtx;
  if(fallbackCtx&&fallbackCtx.state!=="closed")return fallbackCtx;
  var Ctor=window.AudioContext||window.webkitAudioContext;
  if(typeof Ctor!=="function")return null;
  try{
    fallbackCtx=new Ctor();
    return fallbackCtx;
  }catch(_){return null;}
}

function stopSynthBgm(){
  if(bgmTimer!==null){
    window.clearInterval(bgmTimer);
    bgmTimer=null;
  }
}

function stopCustomBgm(clearSrc){
  if(!bgmAudioEl)return;
  try{bgmAudioEl.pause();}catch(_){}
  if(clearSrc){
    try{bgmAudioEl.removeAttribute("src");bgmAudioEl.load();}catch(_){}
    bgmAudioSrc="";
  }
}

function playSynthStep(recipe){
  if(state.paused||document.hidden||!state.unlocked||state.bgm)return;
  var ctx=primaryCtx&&primaryCtx.state!=="closed"?primaryCtx:fallbackCtx;
  if(!ctx||ctx.state!=="running")return;
  var notes=recipe.bgmNotes;
  if(!notes||!notes.length)return;
  var stepIdx=bgmStep%notes.length;
  var hz=notes[stepIdx];
  bgmStep=(bgmStep+1)%notes.length;
  var bus=ensureSynthBgmBus(ctx,recipe)||ctx.destination;
  var t=ctx.currentTime+0.005;
  var vol=recipe.bgmVol||0.09;
  var dec=recipe.bgmDecay||0.26;

  if(hz&&hz>0){
    try{
      internalNode=true;
      var osc=ctx.createOscillator();
      var g=ctx.createGain();
      internalNode=false;
      ownNodes.add(osc);ownNodes.add(g);
      osc.type=recipe.bgmWave||"sine";
      osc.frequency.setValueAtTime(hz,t);
      if(recipe.sfxStyle==="woodfish"){
        osc.frequency.exponentialRampToValueAtTime(Math.max(40,hz*0.76),t+Math.min(0.11,dec));
      }
      g.gain.setValueAtTime(0.0001,t);
      g.gain.linearRampToValueAtTime(vol,t+0.016);
      g.gain.exponentialRampToValueAtTime(0.0001,t+dec);
      prevConnect.call(osc,g);
      prevConnect.call(g,bus);
      osc.start(t);
      osc.stop(t+dec+0.03);
    }catch(_){internalNode=false;}
  }

  // Subtle warm bass note on every 4th step so the loop feels full & distinct.
  var bass=recipe.bgmBass;
  if(bass&&bass.length&&stepIdx%4===0){
    var bHz=bass[Math.floor(stepIdx/4)%bass.length];
    if(bHz&&bHz>0){
      try{
        internalNode=true;
        var bo=ctx.createOscillator();
        var bg=ctx.createGain();
        internalNode=false;
        ownNodes.add(bo);ownNodes.add(bg);
        var bLen=Math.max(0.38,((recipe.bgmStepMs||260)*3.4)/1000);
        bo.type=recipe.sfxStyle==="cyber"?"triangle":"sine";
        bo.frequency.setValueAtTime(bHz,t);
        bg.gain.setValueAtTime(0.0001,t);
        bg.gain.linearRampToValueAtTime(vol*0.58,t+0.03);
        bg.gain.exponentialRampToValueAtTime(0.0001,t+bLen);
        prevConnect.call(bo,bg);
        prevConnect.call(bg,bus);
        bo.start(t);
        bo.stop(t+bLen+0.04);
      }catch(_){internalNode=false;}
    }
  }
}

function syncBgm(){
  // If the game's own AudioContext is already running, treat the iframe as gesture-unlocked immediately.
  if(!state.unlocked&&primaryCtx&&primaryCtx.state==="running"){
    state.unlocked=true;
  }
  syncDucking();
  if(state.paused||document.hidden||!state.unlocked){
    stopSynthBgm();
    stopCustomBgm(false);
    return;
  }
  var wantBgm=effectiveBgmOn();
  if(state.bgm&&wantBgm){
    stopSynthBgm();
    try{
      if(!bgmAudioEl){
        bgmAudioEl=new Audio();
        bgmAudioEl.loop=true;
        bgmAudioEl.preload="auto";
        bgmAudioEl.volume=0.42;
      }
      if(bgmAudioSrc!==state.bgm){
        bgmAudioSrc=state.bgm;
        bgmAudioEl.src=state.bgm;
        bgmAudioEl.currentTime=0;
      }
      var p=bgmAudioEl.play();
      if(p&&typeof p.catch==="function")p.catch(function(){});
    }catch(_){}
    return;
  }
  stopCustomBgm(!state.bgm);
  var r=activeRecipe();
  if(!r||!wantBgm||!r.bgmNotes||!r.bgmNotes.length){
    stopSynthBgm();
    return;
  }
  var ctx=getBgmContext();
  if(ctx&&ctx.state==="suspended"&&typeof ctx.resume==="function"){
    ctx.resume().catch(function(){});
  }
  stopSynthBgm();
  bgmStep=0;
  var stepMs=Math.max(120,r.bgmStepMs||260);
  playSynthStep(r);
  bgmTimer=window.setInterval(function(){
    var cur=activeRecipe();
    if(!cur||!effectiveBgmOn()){stopSynthBgm();return;}
    playSynthStep(cur);
  },stepMs);
}

function isSafeBgmSrc(raw){
  if(typeof raw!=="string")return false;
  var s=raw.trim();
  if(!s)return false;
  if(/^data:audio\\/[a-z0-9.+-]+;base64,/i.test(s))return true;
  if(/^[A-Za-z0-9][A-Za-z0-9_./-]*$/.test(s)&&s.indexOf("..")===-1&&s.length<=240)return true;
  return false;
}

function applyAudioState(next){
  if(!next||typeof next!=="object")return;
  if(typeof next.soundId==="string"){
    state.soundId=RECIPES[next.soundId]?next.soundId:"${ORIGINAL_SOUND_ID}";
  }
  if(next.bgm===null||next.bgm===""){
    state.bgm="";
  }else if(isSafeBgmSrc(next.bgm)){
    state.bgm=next.bgm.trim();
  }
  if(next.bgmEnabled===null||next.bgmEnabled===undefined){
    state.bgmEnabled=null;
  }else if(typeof next.bgmEnabled==="boolean"){
    state.bgmEnabled=next.bgmEnabled;
  }
  updateAllChains();
  syncBgm();
}

function onGesture(ev){
  var gestureAt=Date.now();
  lastGestureAt=gestureAt;
  if(!state.unlocked){
    state.unlocked=true;
    syncBgm();
  }else if(state.bgm&&effectiveBgmOn()&&bgmAudioEl&&bgmAudioEl.paused&&!state.paused&&!document.hidden){
    var p=bgmAudioEl.play();
    if(p&&typeof p.catch==="function")p.catch(function(){});
  }else if(activeRecipe()&&effectiveBgmOn()&&bgmTimer===null&&!state.paused&&!document.hidden){
    syncBgm();
  }
  // Strictly follow original audio structure: only emit subtle tap feedback on silent templates
  // that have never produced any native SFX node.
  if(ev&&ev.type==="pointerdown"&&activeRecipe()&&!gameEverEmittedSfx&&!state.paused&&!document.hidden){
    if(tapCueTimer!==null)window.clearTimeout(tapCueTimer);
    tapCueTimer=window.setTimeout(function(){
      tapCueTimer=null;
      var cur=activeRecipe();
      if(!cur||gameEverEmittedSfx||lastNativeSfxAt>=gestureAt-20)return;
      var ctx=getBgmContext();
      if(!ctx)return;
      if(ctx.state==="suspended"&&typeof ctx.resume==="function"){
        ctx.resume().catch(function(){});
      }
      playPackSfxCue(ctx,cur,0.12,++tapCounter,0.68);
    },60);
  }
}

window.addEventListener("pointerdown",onGesture,{capture:true,passive:true});
window.addEventListener("keydown",onGesture,{capture:true,passive:true});
window.addEventListener("touchstart",onGesture,{capture:true,passive:true});
document.addEventListener("visibilitychange",function(){syncBgm();});

window.addEventListener("message",function(ev){
  var d=ev&&ev.data;
  if(!d||typeof d!=="object")return;
  if(d.type==="og-audio"){
    applyAudioState(d);
  }else if(d.type==="og-pause"){
    state.paused=true;
    syncBgm();
  }else if(d.type==="og-resume"){
    state.paused=false;
    syncBgm();
  }
});

try{
  if(window.parent&&window.parent!==window){
    window.parent.postMessage({type:"om:remix-audio-ready"},"*");
  }
}catch(_){}
})();</script>`;
}

/**
 * Injects the remix audio runtime script inside `<head>` if not already present.
 * Note: call BEFORE `injectGameAudioBridgeHtml` / `injectAudioGuardHtml` when prepending after
 * `<head>` so the mute/volume bridge wraps `AudioNode.prototype.connect` first at runtime.
 */
export function injectRemixAudioHtml(
  rawHtml: Buffer | string,
  defaultConfig?: RemixAudioRuntimeConfig | null,
): Buffer {
  const html = Buffer.isBuffer(rawHtml) ? rawHtml.toString('utf8') : rawHtml;
  if (!html || /<script\b[^>]*\bdata-om-remix-audio\b/i.test(html)) {
    return Buffer.isBuffer(rawHtml) ? rawHtml : Buffer.from(html, 'utf8');
  }
  const script = buildRemixAudioScript(defaultConfig);
  let out: string;
  if (/<head\b[^>]*>/i.test(html)) {
    out = html.replace(/<head\b[^>]*>/i, match => `${match}\n${script}`);
  } else if (/<html\b[^>]*>/i.test(html)) {
    out = html.replace(/<html\b[^>]*>/i, match => `${match}\n<head>\n${script}\n</head>`);
  } else if (/<!doctype[^>]*>/i.test(html)) {
    out = html.replace(/<!doctype[^>]*>/i, match => `${match}\n${script}`);
  } else {
    out = `${script}\n${html}`;
  }
  return Buffer.from(out, 'utf8');
}
