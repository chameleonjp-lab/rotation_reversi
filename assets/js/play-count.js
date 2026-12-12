// Keep only starts awaiting handoff to the lab's shared sender.
export function createPlayCounter({storage, loadSender, now=Date.now, online=()=>true, schedule, resumeSender=false}) {
  const prefix='rotation-reversi:pending-start:';
  const pending=new Map();
  const saved=new Set(), handedOff=new Set();
  let sending;
  let retryTimer, retryCount=0, importAttempt=0;
  const retryDelays=[5_000,15_000,30_000,60_000];
  function retry() {
    if(!schedule || retryTimer!==undefined || retryCount>=retryDelays.length || !online()) return;
    retryTimer=schedule(()=>{
      retryTimer=undefined;
      void flush();
    },retryDelays[retryCount++]);
  }
  const validId=id=>typeof id==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
  function reload() {
    try {
      for(let i=0;i<storage.length;i++) {
        const key=storage.key(i);
        if(!key?.startsWith(prefix)) continue;
        const time=Number(storage.getItem(key)), id=key.slice(prefix.length);
        if(validId(id) && Number.isSafeInteger(time) && time>0) {
          pending.set(id,time);
          saved.add(id);
        }
      }
    } catch { /* The current page also keeps unsent starts in memory. */ }
  }
  // A completed local handoff may still have a pending server receipt.
  // Load the shared sender once on reopen, without manufacturing a start.
  let needsResume=resumeSender;
  function flush() {
    if(sending || retryTimer!==undefined || (!pending.size && !needsResume) || !online()) return sending;
    sending=(async()=>{
      try {
        const {ROTATION_PLAY_START_LIST,recordPlayStart}=await loadSender(importAttempt);
        if(ROTATION_PLAY_START_LIST!==1 || typeof recordPlayStart?.durable!=='function')
          throw new Error('Rotation play count batch receiver unavailable');
        needsResume=false;
        for(const [id,startedAt] of pending) {
          try {
            const current=storage?.getItem(prefix+id);
            if(saved.has(id) && current == null) {
              pending.delete(id); saved.delete(id); handedOff.add(id);
              continue;
            }
            if(current != null && Number(current)!==startedAt) continue;
          } catch { /* The shared receiver still verifies any existing receipt. */ }
          if(await recordPlayStart.durable('rotation_reversi',{id,startedAt,mode:'default'})!==true) continue;
          pending.delete(id); saved.delete(id); handedOff.add(id);
          try {
            if(Number(storage.getItem(prefix+id))===startedAt) storage.removeItem(prefix+id);
          } catch { /* Retry uses the same UUID. */ }
        }
      } catch { importAttempt++; }
    })().finally(()=>{
      sending=null;
      if(pending.size || needsResume) retry();
      else retryCount=0;
    });
    return sending;
  }
  function capture(id) {
    if(!validId(id) || handedOff.has(id)) return;
    const time=pending.get(id) ?? now();
    pending.set(id,time);
    persistOnClose();
    return flush();
  }
  reload();
  // Preserve in-memory receipts if the browser briefly denied local storage.
  function persistOnClose() {
    for(const [id,time] of pending) try {
      if(saved.has(id)) continue;
      if(storage.getItem(prefix+id)==null) storage.setItem(prefix+id,String(time));
      if(Number(storage.getItem(prefix+id))===time) saved.add(id);
    } catch { /* A still-denied storage API cannot make a receipt durable. */ }
  }
  return {capture,flush,persistOnClose};
}

let counter;
if(['https://chameleonjp-lab.github.io','https://chameleonjp.com'].includes(globalThis.location?.origin)) {
  const storage={
    get length(){return globalThis.localStorage.length;},key:i=>globalThis.localStorage.key(i),
    getItem:k=>globalThis.localStorage.getItem(k),setItem:(k,v)=>globalThis.localStorage.setItem(k,v),
    removeItem:k=>globalThis.localStorage.removeItem(k),
  };
  counter=createPlayCounter({
    resumeSender:true,
    storage, online:()=>navigator.onLine!==false, schedule:(fn,delay)=>setTimeout(fn,delay),
    loadSender:attempt=>import('/chameleonjp_lab/play-start.js'+(attempt?'?rotation-list='+attempt:'')),
  });
  void counter.flush();
  for(const event of ['online','pageshow']) globalThis.addEventListener(event,()=>counter.flush());
  globalThis.addEventListener('pagehide',()=>counter.persistOnClose());
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) void counter.flush();});
}
export const countMatch = id => counter?.capture(id);
