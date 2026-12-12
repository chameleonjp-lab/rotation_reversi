// Keep only starts awaiting handoff to the lab's shared sender.
export function createPlayCounter({storage, backup, loadSender, now=Date.now, online=()=>true, schedule, resumeSender=false}) {
  const prefix='rotation-reversi:pending-start:';
  const pending=new Map();
  const saved=new Map(), handedOff=new Set();
  const backupWrites=new Map(), backed=new Map();
  let needsBackupRead=Boolean(backup);
  let sending;
  function saveBackup(id,time) {
    if(!backup || backed.has(id)) return;
    if(!backupWrites.has(id)) {
      const task=Promise.resolve().then(()=>backup.save(id,time)).then(savedExactly=>{
        if(savedExactly!==false && pending.has(id)) restoreBackup(id,Number.isSafeInteger(savedExactly)&&savedExactly>0?savedExactly:time);
      }).catch(()=>{}).finally(()=>backupWrites.delete(id));
      backupWrites.set(id,task);
    }
    return backupWrites.get(id);
  }
  function restoreBackup(id,time) {
    backed.set(id,time);
    pending.set(id,Math.min(pending.get(id)??time,time));
  }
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
        const raw=storage.getItem(key), time=Number(raw), id=key.slice(prefix.length);
        if(validId(id) && Number.isSafeInteger(time) && time>0) {
          pending.set(id,time);
          saved.set(id,raw);
        }
      }
    } catch { /* The current page also keeps unsent starts in memory. */ }
  }
  // A completed local handoff may still have a pending server receipt.
  // Load the shared sender once on reopen, without manufacturing a start.
  let needsResume=resumeSender;
  function flush() {
    if(sending || retryTimer!==undefined || (!pending.size && !needsResume && !needsBackupRead) || !online()) return sending;
    // Retry local persistence even while the sender itself is still unavailable.
    persistOnClose();
    sending=(async()=>{
      try {
        if(needsBackupRead) {
          try {
            for(const [id,time] of await backup.list()) {
              if(!validId(id) || !Number.isSafeInteger(time) || time<=0 || handedOff.has(id)) continue;
              restoreBackup(id,time);
            }
            needsBackupRead=false;
          } catch { /* Journal may be temporarily unavailable; LocalStorage remains independent. */ }
        }
        if(!pending.size && !needsResume) return;
        const {ROTATION_PLAY_START_LIST,recordPlayStart}=await loadSender(importAttempt);
        if(ROTATION_PLAY_START_LIST!==1 || typeof recordPlayStart?.durable!=='function')
          throw new Error('Rotation play count batch receiver unavailable');
        needsResume=false;
        for(const [id] of pending) {
          const backupWrite=backupWrites.get(id);
          if(backupWrite) await backupWrite;
          const startedAt=pending.get(id);
          let removeLocal;
          try {
            const current=storage?.getItem(prefix+id);
            if(saved.has(id) && current == null && !backed.has(id) && !backupWrites.has(id)) {
              pending.delete(id); saved.delete(id); handedOff.add(id);
              continue;
            }
            if(current != null && Number(current)!==startedAt && current!==saved.get(id)) continue;
            if(current != null) removeLocal=current;
          } catch { /* The shared receiver still verifies any existing receipt. */ }
          if(await recordPlayStart.durable('rotation_reversi',{id,startedAt,mode:'default'})!==true) continue;
          const backupTime=backed.get(id);
          pending.delete(id); saved.delete(id); handedOff.add(id);
          try {
            if(removeLocal!==undefined && storage.getItem(prefix+id)===removeLocal) storage.removeItem(prefix+id);
          } catch { /* Retry uses the same UUID. */ }
          if(backupTime!==undefined) try {
            await backup.remove(id,backupTime);
            backed.delete(id);
          } catch { /* The shared receiver has accepted this exact ID; another open may retry it. */ }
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
    const send=flush();
    const save=backupWrites.get(id);
    return save ? Promise.all([save,send]).then(()=>{}) : send;
  }
  reload();
  // Preserve in-memory receipts if the browser briefly denied local storage.
  function persistOnClose() {
    for(const [id,time] of pending) {
      if(saved.has(id)) continue;
      try {
        if(storage.getItem(prefix+id)==null) storage.setItem(prefix+id,String(time));
        const raw=storage.getItem(prefix+id);
        if(Number(raw)===time) saved.set(id,raw);
      } catch { /* IndexedDB may still be available. */ }
      if(!saved.has(id)) void saveBackup(id,time);
    }
  }
  return {capture,flush,persistOnClose};
}

function createIndexedBackup(indexedDB) {
  const name='rotation-reversi-pending-start-v1';
  const store='receipts';
  // Open without the network-loaded sender; retry temporary open failures.
  let opening;
  function open() {
    if(!opening) opening=new Promise((resolve,reject)=>{
      if(!indexedDB) {reject(Error('IndexedDB unavailable'));return;}
      const query=indexedDB.open(name,1);
      let blocked=false;
      query.onupgradeneeded=()=>query.result.createObjectStore(store);
      query.onsuccess=()=>{
        const connection=query.result;
        if(blocked) {connection.close();return;}
        connection.onversionchange=()=>{connection.close();opening=undefined;};
        resolve(connection);
      };
      query.onerror=()=>reject(query.error);
      query.onblocked=()=>{blocked=true;reject(Error('IndexedDB open blocked'));};
    }).catch(error=>{opening=undefined;throw error;});
    return opening;
  }
  async function change(mode,work) {
    const connection=await open();
    return new Promise((resolve,reject)=>{
      const tx=connection.transaction(store,mode);
      const table=tx.objectStore(store);
      let value;
      tx.oncomplete=()=>resolve(value);
      tx.onabort=()=>reject(tx.error??Error('backup transaction aborted'));
      work(table,v=>{value=v});
    });
  }
  return {
    list:()=>change('readonly',(table,result)=>{
      const rows=[];
      const query=table.openCursor();
      query.onsuccess=()=>{
        const cursor=query.result;
        if(cursor) {rows.push([cursor.key,cursor.value]);cursor.continue();}
        else result(rows);
      };
    }),
    save:(id,time)=>change('readwrite',(table,result)=>{
      const query=table.get(id);
      query.onsuccess=()=>{
        if(query.result===undefined) table.add(time,id);
        result(query.result===undefined?time:query.result);
      };
    }),
    remove:(id,time)=>change('readwrite',table=>{
      const query=table.get(id);
      query.onsuccess=()=>{if(query.result===time)table.delete(id);};
    }),
  };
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
    storage, backup:createIndexedBackup(globalThis.indexedDB), online:()=>navigator.onLine!==false, schedule:(fn,delay)=>setTimeout(fn,delay),
    loadSender:attempt=>import('/chameleonjp_lab/play-start.js'+(attempt?'?rotation-list='+attempt:'')),
  });
  void counter.flush();
  for(const event of ['online','pageshow']) globalThis.addEventListener(event,()=>counter.flush());
  globalThis.addEventListener('pagehide',()=>counter.persistOnClose());
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) void counter.flush();});
}
export const countMatch = id => counter?.capture(id);
