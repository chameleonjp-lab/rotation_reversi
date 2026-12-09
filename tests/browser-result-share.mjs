import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin='https://rotation-share.test';
const tags=['#回転リバーシ','#Rotation Reversi'];
const assertTags=text=>{
  const lines=text.split('\n');
  const captionLines=lines.at(-1).startsWith('https://')?lines.slice(0,-1):lines;
  assert.deepEqual(captionLines.slice(-2),tags);
  for(const tag of tags)assert.equal(lines.filter(line=>line===tag).length,1);
};
const paths=['index.html','assets/css/game.css','assets/css/utilities.css','assets/js/game.js','assets/js/i18n.js','assets/js/online-client.js','assets/js/online-config.js','assets/workers/cpu.js'];
const files=new Map(await Promise.all(paths.map(async f=>[f,await readFile(f,'utf8')])));
files.set('assets/js/game.js',files.get('assets/js/game.js').replace('    })();',`
  window.fixture={
    locale(lang){saveLang(lang);applyTranslations();},
    outcome(mode, result, own=BLACK){
      setScreen("game");
      remoteState=null;
      Object.assign(state,{mode,boardSize:6,rotationMode:"alt",viewMode:"top",difficulty:"normal",playerColor:own});
      buildBoardGeometry(6);state.tilt=state.targetTilt=0;
      state.board=Array.from({length:6},(_,i)=>Array(6).fill(i<(result==="win"?4:result==="draw"?3:2)?BLACK:WHITE));
      state.gameOver=true;
      state.moveCount=32;state.shiftCount=30;state.cpuUndoCount=3;
      state.online.myColor=own;
      populateResultData();
      setScreen("result");
    },
    languages:LANG_ORDER.map(l=>l.code),
  };
    })();`));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE});
try{
 const context=await browser.newContext({serviceWorkers:'block',viewport:{width:402,height:700},acceptDownloads:true});
 const external=[],errors=[];
 await context.route('**/*',r=>{
   const u=new URL(r.request().url()),p=u.pathname.slice(1)||'index.html';
   if(u.origin!==origin){external.push(u.origin);return r.abort();}
   if(!files.has(p))return r.fulfill({status:204});
   return r.fulfill({body:files.get(p),contentType:p.endsWith('.js')?'text/javascript':p.endsWith('.css')?'text/css':'text/html'});
 });
 await context.addInitScript(()=>{
   window.testSharing={kind:'fallback',calls:[],accepted:[]};
   Object.defineProperty(navigator,'canShare',{configurable:true,value:data=>{
     window.testSharing.calls.push(['can',data]);return window.testSharing.kind!=='fallback';
   }});
   Object.defineProperty(navigator,'share',{configurable:true,value:async data=>{
     window.testSharing.calls.push(['share',data]);
     if(window.testSharing.kind==='cancel')throw new DOMException('cancelled','AbortError');
     if(window.testSharing.kind==='fail')throw new DOMException('failed','NotAllowedError');
     window.testSharing.accepted.push(data);
   }});
 });
 const p=await context.newPage();
 p.on('pageerror',e=>errors.push(e.message));
 await p.goto(origin);
 await p.waitForFunction(()=>!!window.fixture);
 const btn=p.locator('#btn-result-share'),dlg=p.locator('#result-share-dialog');
 const ready=()=>p.waitForFunction(()=>!document.getElementById('btn-result-share').disabled);
 const make=async(mode,outcome,own)=>{await p.evaluate(args=>fixture.outcome(...args),[mode,outcome,own]);await ready();};
 const mode=kind=>p.evaluate(kind=>{testSharing.kind=kind;},kind);
 await p.evaluate(()=>fixture.locale('ja'));
 await make('cpu','win');
 await mode('native');
 await btn.click();
 const native=await p.evaluate(async()=>{
   const d=testSharing.accepted.at(-1),file=d.files[0],bytes=new Uint8Array(await file.arrayBuffer());
   const bitmap=await createImageBitmap(file);
   return {name:file.name,type:file.type,bytes:[...bytes.slice(0,8)],w:bitmap.width,h:bitmap.height,text:d.text};
 });
 assert.equal(native.name,'rotation-reversi-result.png');
 assert.equal(native.type,'image/png'); assert.deepEqual(native.bytes,[137,80,78,71,13,10,26,10]);
 assert.equal(native.w,720); assert.ok(native.h>=980);
 assertTags(native.text);
 assert.match(native.text,/回転リバーシ/); assert.match(native.text,/24 \/ .*12/);
 assert.match(native.text,/https:\/\/chameleonjp-lab.github.io\/rotation_reversi\/$/);
 assert.equal(await dlg.isVisible(),false);
 if(process.env.SHARE_IMAGE) {
  const bytes=await p.evaluate(async()=>Array.from(new Uint8Array(await testSharing.accepted.at(-1).files[0].arrayBuffer())));
  await writeFile(process.env.SHARE_IMAGE,Buffer.from(bytes));
 }
 await mode('cancel'); await btn.click(); assert.equal(await dlg.isVisible(),false);
 await mode('fail'); await btn.click(); assert.equal(await dlg.isVisible(),true);
 const save=p.locator('#result-share-save'),post=p.locator('#result-share-post');
 const first=await save.getAttribute('href');assert.match(first,/^blob:/);
 const downloadEvent=p.waitForEvent('download');
 await save.click();
 assert.equal((await downloadEvent).suggestedFilename(),'rotation-reversi-result.png');
 const intent=new URL(await post.getAttribute('href'));
 assert.equal(intent.origin,'https://x.com');assert.equal(intent.pathname,'/intent/tweet');
 assert.equal(intent.searchParams.get('url'),'https://chameleonjp-lab.github.io/rotation_reversi/');
 assertTags(intent.searchParams.get('text'));
 assert.match(intent.searchParams.get('text'),/24 \/ .*12/);
 assert.equal(await post.getAttribute('target'),'_blank');
 await p.locator('#result-share-close').click();
 await make('pvp','draw'); await mode('fallback'); await btn.click();
 assert.notEqual(await save.getAttribute('href'),first);
 assert.match(new URL(await post.getAttribute('href')).searchParams.get('text'),/18 \/ .*18/);
 await p.locator('#result-share-close').click();
 // A browser that can export a Blob but throws when wrapping it in File
 // must still get an image download and an enabled X composer.
 await p.evaluate(()=>{window.savedFile=window.File;window.File=class {constructor(){throw new TypeError('File unsupported');}};});
 await make('cpu','loss'); await mode('native'); await btn.click();
 assert.equal(await dlg.isVisible(),true);
 assert.match(await save.getAttribute('href'),/^blob:/);
 await p.locator('#result-share-close').click();
 await p.evaluate(()=>{window.File=window.savedFile;});
 // If PNG conversion cannot complete, text and canonical URL still work.
 await p.evaluate(()=>{window.savedToBlob=HTMLCanvasElement.prototype.toBlob;HTMLCanvasElement.prototype.toBlob=function(done){done(null);};});
 await make('pvp','draw'); await btn.click();
 assert.equal(await save.isVisible(),false);
 assert.equal(await post.isVisible(),true);
 assert.equal(new URL(await post.getAttribute('href')).searchParams.get('url'),'https://chameleonjp-lab.github.io/rotation_reversi/');
 await p.locator('#result-share-close').click();
 await p.evaluate(()=>{HTMLCanvasElement.prototype.toBlob=window.savedToBlob;});
 await mode('fallback');
 const metrics=[];
 for(const [width,height] of [[320,420],[667,305],[402,700]]){
  await p.setViewportSize({width,height});
  for(const lang of await p.evaluate(()=>fixture.languages)){
    await p.evaluate(lang=>fixture.locale(lang),lang);
    await make('online','loss',2);
    const m=await btn.boundingBox();
    assert.ok(m.width>=34 && m.y>=0 && m.y+m.height<=height+1,`${lang}: share outside viewport`);
    await btn.click();
    assert.equal(await dlg.isVisible(),true);
    const body=await dlg.boundingBox();
    assert.ok(body.y>=0 && body.y+body.height<=height+1);
    assert.equal(await save.isVisible(),true); assert.equal(await post.isVisible(),true);
    assert.equal(await p.locator('#result-share-close').isVisible(),true);
    const text=new URL(await post.getAttribute('href')).searchParams.get('text');
    assertTags(text);
    assert.match(text,/12 \/ .*24/);
    await p.locator('#result-share-close').click();
    metrics.push([width,height,lang]);
  }
 }
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 console.log(JSON.stringify({formats:['image/png','native-share-stub','cancel','fallback-download','intent-not-opened','new-result','file-unsupported','text-only-fallback'],layouts:metrics.length,errors,external}));
}finally{await browser.close();}
