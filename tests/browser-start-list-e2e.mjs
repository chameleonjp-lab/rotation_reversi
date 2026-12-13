import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname,resolve,sep } from 'node:path';

const engine=process.env.START_COUNT_ENGINE||'chromium';
const browsers=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const {PGlite}=createRequire(import.meta.url)(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const fixture=process.env.LAB_LIST_FIXTURE;
assert.ok(fixture,'a pinned Lab fixture directory is required');
const common=new Map(await Promise.all(['play-start.js','play-start-backup.mjs'].map(async name=>[name,await readFile(resolve(fixture,name))])));
const sql=await readFile(resolve(fixture,'legacy-start-receipt-list-v1.sql'),'utf8');
const browser=await browsers[engine].launch(engine==='chromium'
  ? {args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']} : {});
const db=new PGlite();
const home='https://chameleonjp-lab.github.io/rotation_reversi/';
const origin=new URL(home).origin;
const rpc='https://mlpnjgezrnhdxsxolyzj.supabase.co/rest/v1/rpc/lab_record_play_start_list_v1';
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.jpg':'image/jpeg','.svg':'image/svg+xml','.png':'image/png'};
const prefix='rotation-reversi:pending-start:';
const journalName='rotation-reversi-pending-start-v1';
const slug='rotation_reversi';
const t=Date.parse('2026-12-12T12:00:00Z');
const count=17;
async function until(read,predicate,label) {
  const end=Date.now()+12000;
  let last;
  do {
    last=await read();
    if(predicate(last))return last;
    await new Promise(r=>setTimeout(r,50));
  } while(Date.now()<end);
  assert.fail(label+': '+JSON.stringify(last));
}
const originals=page=>page.evaluate(async ({prefix,journalName})=>{
  try {
    return Object.keys(localStorage).filter(k=>k.startsWith(prefix))
      .map(k=>[k.slice(prefix.length),Number(localStorage.getItem(k))]);
  } catch {}
  const db=await new Promise((yes,no)=>{
    const request=indexedDB.open(journalName,1);
    request.onsuccess=()=>yes(request.result); request.onerror=()=>no(request.error);
  });
  try {
    const store=db.transaction('receipts').objectStore('receipts');
    const read=name=>new Promise((yes,no)=>{
      const request=store[name]();request.onsuccess=()=>yes(request.result);request.onerror=()=>no(request.error);
    });
    const [keys,values]=await Promise.all([read('getAllKeys'),read('getAll')]);
    return keys.map((k,i)=>[k,values[i]]);
  } finally { db.close(); }
},{prefix,journalName});
const pending=page=>page.evaluate(async ()=>{
  const {listFallback}=await import('/chameleonjp_lab/play-start-backup.mjs');
  const fallback=(await listFallback()).filter(x=>x.slug==='rotation_reversi');
  const all=new Map(fallback.map(({id,time})=>[id,time]));
  try {
    for(const k of Object.keys(localStorage)){
      if(!k.startsWith('chameleonjp-lab:play-start-retained:v2:')&&!k.startsWith('chameleonjp-lab:play-start:v1:'))continue;
      const x=JSON.parse(localStorage.getItem(k));
      if(x.slug==='rotation_reversi')all.set(x.id,x.time);
    }
  } catch {}
  return [...all.entries()];
});
const wake=(page,now)=>page.evaluate(now=>{
  window.fixtureNow=now;
  window.fixtureOnline=true;
  window.dispatchEvent(new Event('online'));
},now);
try {
  // The list wrapper is unmodified. The inner one-ID routine is a synthetic
  // idempotency oracle, not the production routine or a time-series reader.
  await db.exec(`
    create role anon; create role authenticated;
    create table public.fixture_ids(id uuid primary key, slug text not null);
    create function public.lab_record_play_start_v1(p_id uuid,p_slug text)
    returns boolean language plpgsql as $$
    begin
      if p_slug is distinct from 'rotation_reversi' then return false; end if;
      insert into public.fixture_ids values (p_id,p_slug) on conflict do nothing;
      return true;
    end $$;
  `);
  await db.exec(sql);
  for(const [denied,loseFirst] of [[false,false],[true,false],[false,true],[true,true]]) {
    const ctx=await browser.newContext({viewport:{width:402,height:700},hasTouch:true,locale:'ja-JP',serviceWorkers:'block'});
    const posted=[], errors=[];
    let drop=loseFirst;
    await db.exec('truncate public.fixture_ids');
    try {
      await ctx.addInitScript(({t,denied})=>{
        window.fixtureNow=t;
        window.fixtureOnline=false;
        Date.now=()=>window.fixtureNow;
        Object.defineProperty(navigator,'onLine',{get:()=>window.fixtureOnline});
        if(denied)Object.defineProperty(window,'localStorage',{get(){throw new DOMException('fixture LocalStorage denied','SecurityError');}});
      },{t,denied});
      await ctx.routeWebSocket('**/*',ws=>ws.close());
      await ctx.route('**/*',async route=>{
        try {
          const req=route.request(),u=new URL(req.url());
          if(u.href===rpc){
            const cors={'access-control-allow-origin':'*','access-control-allow-methods':'POST,OPTIONS','access-control-allow-headers':'apikey,content-type'};
            if(req.method()==='OPTIONS')return route.fulfill({status:204,headers:cors});
            assert.equal(req.method(),'POST');
            const p=req.postDataJSON();
            assert.equal(p.p_game_slug,slug);
            const ids=(await db.query('select public.lab_record_play_start_list_v1($1,$2::uuid[]) as ids',
              [p.p_game_slug,'{'+p.p_play_ids.join(',')+'}'])).rows[0].ids;
            posted.push({ids:p.p_play_ids,bytes:Buffer.byteLength(req.postData()),response:Buffer.byteLength(JSON.stringify(ids))});
            if(drop){drop=false;return route.abort('failed');}
            return route.fulfill({json:ids,headers:cors});
          }
          if(u.origin===origin && u.pathname.startsWith('/chameleonjp_lab/')){
            const bytes=common.get(u.pathname.split('/').at(-1));
            if(bytes)return route.fulfill({contentType:'text/javascript',body:bytes});
          }
          if(!u.href.startsWith(home)||req.method()!=='GET')return route.abort();
          const rel=decodeURIComponent(u.pathname.slice('/rotation_reversi/'.length)||'index.html');
          const path=resolve(rel);
          if(!path.startsWith(resolve('.')+sep))return route.abort();
          const bytes=await readFile(path).catch(()=>null);
          if(!bytes)return route.fulfill({status:404});
          return route.fulfill({contentType:types[extname(path)]||'application/octet-stream',body:bytes});
        } catch(e){errors.push(e);await route.abort().catch(()=>{});}
      });
      let page=await ctx.newPage();
      await page.goto(home);
      await page.locator('#btn-start-game').waitFor({state:'visible'});
      assert.equal(posted.length,0);
      await page.locator('#btn-start-game').click();
      for(let i=1;i<count;i++)await page.locator('#game-btn-reset').click();
      const before=await until(()=>originals(page),x=>x.length===count,'real starts were not all persisted');
      assert.equal(new Set(before.map(([id])=>id)).size,count);
      assert.ok(before.every(([,time])=>time===t));
      assert.equal(posted.length,0,'offline starts must not POST');
      await page.close();

      page=await ctx.newPage();
      await page.goto(home);
      await wake(page,t+59999);
      const after=await until(()=>pending(page),x=>x.length===count,'two durable layers lost a start on handoff');
      assert.deepEqual([...after].sort(),[...before].sort());
      assert.equal(posted.length,0,'no network start before the initial window');
      let firstFlush=t+120000;
      if(loseFirst){
        await wake(page,t+120000);
        const mark=page=>page.evaluate(async ()=>{
          const {readLegacyRetry}=await import('/chameleonjp_lab/play-start-backup.mjs');
          try { return JSON.parse(localStorage.getItem('chameleonjp-lab:play-start-legacy-retry:v2')); }
          catch { return readLegacyRetry(); }
        });
        const retry=await until(()=>mark(page),x=>x?.attempts===1,'lost response must record backoff');
        assert.ok(Number.isSafeInteger(retry.due)&&retry.due>t+120000,'retry must wait after a lost reply');
        firstFlush=retry.due;
        assert.equal(posted.length,1);
        assert.deepEqual((await pending(page)).sort(),before.toSorted());
        assert.equal((await db.query('select count(*)::int as count from public.fixture_ids')).rows[0].count,denied?1:16);
        await page.close();
        page=await ctx.newPage();
        await page.goto(home);
      }
      const remaining=new Map(before);
      for(let wave=0;remaining.size>0&&wave<count;wave++){
        await wake(page,firstFlush+wave*60000);
        const take=denied?1:Math.min(16,remaining.size);
        const index=wave+(loseFirst?1:0);
        const afterAck=await until(()=>pending(page),x=>x.length===remaining.size-take,'ACK did not leave the expected durable remainder');
        assert.equal(posted.length,index+1,'one committed request per wave');
        const acked=posted[index].ids;
        assert.equal(acked.length,take);
        for(const id of acked) assert.ok(remaining.delete(id),'ACK must identify an original, still-pending start exactly once');
        assert.deepEqual(afterAck.toSorted(),[...remaining].toSorted(),'ACK must retire exactly its IDs and preserve every other timestamp');
        const expectedCommitted=new Set(posted.flatMap(x=>x.ids)).size;
        assert.equal((await db.query('select count(*)::int as count from public.fixture_ids')).rows[0].count,expectedCommitted,'receiver must count each original exactly once, even mid-replay');
      }
      assert.equal(remaining.size,0);
      const grouped=posted.slice(loseFirst?1:0);
      assert.deepEqual(grouped.map(x=>x.ids.length),denied?Array(count).fill(1):[16,1]);
      // A reopen can change storage enumeration for starts with identical times.
      // The protocol guarantees stable individual IDs, not an identical list envelope.
      if(loseFirst)assert.ok(posted[0].ids.every(id=>grouped.some(x=>x.ids.includes(id))),'every committed ID from the lost reply must be retried');
      assert.deepEqual(grouped.flatMap(x=>x.ids).sort(),before.map(([id])=>id).sort());
      assert.equal((await db.query('select count(*)::int as count from public.fixture_ids')).rows[0].count,count);
      assert.deepEqual(errors,[]);
      console.log(JSON.stringify({engine,storage:denied?'indexeddb-only':'local-storage',games:count,
        lostAck:loseFirst,postCount:posted.length,listSizes:posted.map(x=>x.ids.length),sentJsonBytes:posted.reduce((n,x)=>n+x.bytes,0),
        receivedJsonBytes:posted.reduce((n,x)=>n+x.response,0)}));
    } catch(e){throw new AggregateError([e,...errors],denied?'indexeddb-only':'local-storage');}
    finally {await ctx.close();}
  }
} finally {await browser.close();await db.close();}
