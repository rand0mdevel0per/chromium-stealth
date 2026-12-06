const { test }=require('node:test');
const assert=require('node:assert/strict');
const { Browser, CHROMIUM_MAJOR }=require('../../dist');
const { fixture }=require('../fixtures/server.cjs');
const executablePath=process.env.SCHAUTO_TEST_EXECUTABLE;
const skip=!executablePath && 'Set SCHAUTO_TEST_EXECUTABLE to run real browser tests';
const options={executablePath,timezone:'Etc/UTC',language:'en-US',fingerprintSeed:17,sandbox:process.env.SCHAUTO_TEST_NO_SANDBOX!=='1'};

test('real browser: first script, request headers, workers, frames, popups and screenshot',{skip,timeout:90000},async()=>{
 const f=await fixture();let b;
 try {
  b=await Browser.launch({...options,device:'Desktop Win',acceptLanguage:'en-US,en;q=0.9,fr;q=0.8'});
  assert.equal(b.runtime.major,CHROMIUM_MAJOR);
  const ctx=await b.newContext(),page=await ctx.newPage();
  assert.equal(await page.evaluate(()=>navigator.platform),'Win32');
  await page.goto(f.origin);
  assert.equal(await page.evaluate(async()=>{const e=document.createElement('div');e.id='ad-unit';document.body.append(e);await new Promise(r=>requestAnimationFrame(r));return getComputedStyle(e).display}),'none');
  const first=await page.evaluate(()=>window.first);
  assert.match(first.ua,new RegExp(`Chrome/${CHROMIUM_MAJOR}\\.0\\.0\\.0`));
  assert.equal(first.platform,'Win32');assert.equal(first.cpu,12);assert.equal(first.timezone,'UTC');
  const hints=await page.evaluate(()=>navigator.userAgentData.getHighEntropyValues(['fullVersionList','platformVersion','architecture','bitness']));
  assert.equal(hints.fullVersionList.find(x=>x.brand==='Chromium').version,b.runtime.fullVersion);
  const headers=await page.evaluate(()=>fetch('/headers').then(r=>r.json()));
  assert.equal(headers['user-agent'],first.ua);assert.equal(headers['accept-language'],'en-US,en;q=0.9,fr;q=0.8');assert.equal(headers['sec-ch-ua-platform'],'"Windows"');
  assert.ok(headers['sec-ch-ua-full-version-list'].includes(b.runtime.fullVersion));
  assert.ok(headers['sec-fetch-site']);
  const worker=await page.evaluate(()=>new Promise((resolve,reject)=>{const w=new Worker('/worker.js');w.onmessage=e=>{w.terminate();resolve(e.data)};w.onerror=e=>reject(new Error(e.message));}));
  assert.equal(worker.ua,first.ua);assert.equal(worker.platform,'Win32');assert.equal(worker.cpu,12);assert.equal(worker.timezone,first.timezone);
  assert.equal(worker.hints.fullVersionList.find(x=>x.brand==='Chromium').version,b.runtime.fullVersion);
  const frame=await page.evaluate(()=>new Promise(resolve=>{const listener=e=>{if(e.data.frame){removeEventListener('message',listener);resolve(e.data.frame)}};addEventListener('message',listener);const el=document.createElement('iframe');el.src=location.href.replace('127.0.0.1','localhost')+'frame';document.body.append(el)}));
  assert.equal(frame.platform,'Win32');assert.equal(frame.ua,first.ua);assert.equal(frame.cpu,12);
  await page.evaluate(()=>{window.popupReady=new Promise(resolve=>{const listener=e=>{if(e.data.popup){removeEventListener('message',listener);resolve(e.data.popup)}};addEventListener('message',listener)});const button=document.createElement('button');button.id='popup';button.textContent='Open';button.onclick=()=>window.open('/popup');document.body.prepend(button)});
  const popupBox=await page.image.boundingBox('#popup');
  await page.mouse.click({x:popupBox.x+popupBox.width/2,y:popupBox.y+popupBox.height/2});
  const popup=await page.evaluate(()=>window.popupReady);
  assert.equal(popup.ua,first.ua);assert.equal(popup.platform,'Win32');
  for(const route of ['/worker.js','/frame','/popup']){
   const request=f.requests.find(x=>x.url===route);assert.ok(request,route);
   assert.equal(request.headers['user-agent'],first.ua,`first request UA for ${route}`);
   assert.equal(request.headers['accept-language'],'en-US,en;q=0.9,fr;q=0.8',`first request language for ${route}`);
   // Measured on unmodified M158: worker script fetches omit UA-CH; navigation does not.
   if(route==='/worker.js'){assert.equal(request.headers['sec-ch-ua-platform'],undefined);assert.equal(request.headers['sec-fetch-dest'],'worker')}
   else assert.equal(request.headers['sec-ch-ua-platform'],'"Windows"',`first request hints for ${route}`);
  }
  const box=await page.image.boundingBox('#click');assert.ok(box);
  await page.mouse.click({x:box.x+box.width/2,y:box.y+box.height/2});
  assert.equal(await page.evaluate(()=>document.querySelector('#click').textContent),'clicked');
  const canvas=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=16;const x=c.getContext('2d');x.fillStyle='rgb(80,100,120)';x.fillRect(0,0,16,16);const before=[...x.getImageData(0,0,1,1).data],first=c.toDataURL(),second=c.toDataURL();return{before,after:[...x.getImageData(0,0,1,1).data],stable:first===second}});
  assert.deepEqual(canvas.before,canvas.after);assert.ok(canvas.stable);
  const gl=await page.evaluate(()=>{const gl=document.createElement('canvas').getContext('webgl2');return gl?{limit:gl.getParameter(gl.MAX_TEXTURE_SIZE),vendor:gl.getParameter(gl.VENDOR)}:null});
  if(gl){assert.equal(typeof gl.limit,'number');assert.equal(gl.vendor,b.fingerprint.device.webglVendor)}
  const png=await page.screenshot();assert.equal(png.subarray(1,4).toString(),'PNG');
  assert.ok((await page.image.screenshotElement('#bottom')).length>100);
  await assert.rejects(page.evaluate(()=>{throw new Error('visible evaluation error')}),/visible evaluation error/);
  await page.goto(f.origin+'/#hash');
  await ctx.close();await b.close();await b.close();b=undefined;
 } finally {if(b)await b.close();await f.close()}
});

test('real browser: Android and GMS survive navigation and multiple contexts',{skip,timeout:90000},async()=>{
 const f=await fixture();let b;
 try{
  b=await Browser.launch({...options,device:'Pixel 7',gms:true});
  const c=await b.newContext(),p=await c.newPage(),p2=await c.newPage();
  await p.goto(f.origin);await p2.goto(f.origin);
  const a=await p.evaluate(async()=>({first:window.first,ids:window.__schauto_gms,hints:await navigator.userAgentData.getHighEntropyValues(['formFactors','uaFullVersion'])}));
  assert.match(a.first.ua,/Android 10; K/);assert.equal(a.first.platform,'Linux armv8l');
  assert.equal(a.hints.platform,'Android');assert.equal(a.hints.mobile,true);assert.deepEqual(a.hints.formFactors,['Mobile']);assert.equal(a.hints.uaFullVersion,b.runtime.fullVersion);
  assert.equal(a.ids.gsfId,await p2.evaluate(()=>window.__schauto_gms.gsfId));
  const touchCaps=await p.evaluate(()=>({maxTouchPoints:navigator.maxTouchPoints,ontouchstart:'ontouchstart' in window,coarse:matchMedia('(pointer: coarse)').matches,hoverNone:matchMedia('(hover: none)').matches}));
  assert.equal(touchCaps.maxTouchPoints,5);assert.equal(touchCaps.ontouchstart,true);assert.equal(touchCaps.coarse,true);assert.equal(touchCaps.hoverNone,true);
  await p.evaluate(()=>{window.__touchEvs=[];const btn=document.querySelector('#click');for(const ev of ['touchstart','touchend','pointerdown','click'])btn.addEventListener(ev,e=>window.__touchEvs.push(ev+(e.pointerType?':'+e.pointerType:'')))});
  const mbox=await p.image.boundingBox('#click');assert.ok(mbox);
  await p.mouse.click({x:mbox.x+mbox.width/2,y:mbox.y+mbox.height/2});
  assert.equal(await p.evaluate(()=>document.querySelector('#click').textContent),'clicked');
  const touchEvs=await p.evaluate(()=>window.__touchEvs);
  assert.ok(touchEvs.includes('touchstart')&&touchEvs.includes('pointerdown:touch')&&touchEvs.includes('click:touch'),JSON.stringify(touchEvs));
  await p.evaluate(()=>{document.cookie='contextMarker=one; Path=/; SameSite=Lax'});
  assert.match(await p2.evaluate(()=>document.cookie),/contextMarker=one/);
  const second=await b.newContext(),p3=await second.newPage();
  await p3.goto(f.origin);
  assert.doesNotMatch(await p3.evaluate(()=>document.cookie),/contextMarker=one/);
  assert.notEqual(a.ids.gsfId,await p3.evaluate(()=>window.__schauto_gms.gsfId));
 }finally{if(b)await b.close();await f.close()}
});
