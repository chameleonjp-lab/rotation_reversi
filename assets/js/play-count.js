// Keep only starts awaiting handoff to the lab's shared sender.
export function createPlayCounter({storage, loadSender, now=Date.now}) {
  const prefix='rotation-reversi:pending-start:';
  const pending=new Map();
  let sending;
  function reload() {
    try {
      for(let i=0;i<storage.length;i++) {
        const key=storage.key(i);
        if(!key?.startsWith(prefix)) continue;
        const time=Number(storage.getItem(key)), id=key.slice(prefix.length);
        if(Number.isSafeInteger(time) && time>0) pending.set(id,time);
      }
    } catch { /* The current page also keeps unsent starts in memory. */ }
  }
  function flush() {
    if(sending || !pending.size) return sending;
    sending=(async()=>{
      try {
        const {recordPlayStart}=await loadSender();
        for(const [id,startedAt] of pending) {
          const submit=recordPlayStart.durable ?? recordPlayStart;
          if(!await submit('rotation_reversi',{id,startedAt,mode:'default'})) continue;
          pending.delete(id);
          try { storage.removeItem(prefix+id); } catch { /* Retry uses the same UUID. */ }
        }
      } catch { /* Retry when the page or network becomes available. */ }
    })().finally(()=>{sending=null;});
    return sending;
  }
  function capture(id) {
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return;
    const time=pending.get(id) ?? now();
    pending.set(id,time);
    try { storage.setItem(prefix+id,String(time)); } catch { /* Keep the in-memory copy. */ }
    return flush();
  }
  reload();
  return {capture,flush};
}

let counter;
if(globalThis.location?.origin==='https://chameleonjp-lab.github.io') {
  let storage;
  try{ storage=globalThis.localStorage; }catch{}
  counter=createPlayCounter({storage,loadSender:()=>import('/chameleonjp_lab/play-start.js')});
  void counter.flush();
  for(const event of ['online','pageshow']) globalThis.addEventListener(event,()=>counter.flush());
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) void counter.flush();});
}
export const countMatch = id => counter?.capture(id);
