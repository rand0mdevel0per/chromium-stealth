// Deliberately uses raw CDP: a JS fallback must not make a broken native hook pass.
const {spawn}=require('node:child_process');
const {mkdtemp,rm,writeFile}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join,resolve,dirname}=require('node:path');
const assert=require('node:assert/strict');
const {CDPClient}=require('../dist/cdp-client');
const {waitForEndpoint}=require('../dist/browser');
const {sha256}=require('../dist/browser-install');
const version=require('../chromium-version.json');
async function main(){
 const [executable,reportPath]=process.argv.slice(2);
 if(!executable||!reportPath)throw new Error('Usage: node build/verify-native.cjs EXECUTABLE REPORT.json');
 const profile=await mkdtemp(join(tmpdir(),'schauto-native-probe-'));let proc,cdp;
 try{
  const args=['--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--remote-debugging-port=0',`--user-data-dir=${profile}`,'--fingerprint-seed=17','--fingerprint-webgl-vendor=probe-vendor','--fingerprint-webgl-renderer=probe-renderer','--fingerprint-webgl-unmasked-vendor=probe-unmasked-vendor','--fingerprint-webgl-unmasked-renderer=probe-unmasked-renderer','about:blank'];
  if(process.env.SCHAUTO_TEST_NO_SANDBOX==='1')args.push('--no-sandbox');
  if(process.env.SCHAUTO_TEST_SOFTWARE_GPU==='1')args.push('--use-angle=swiftshader','--enable-unsafe-swiftshader');
  proc=spawn(resolve(executable),args,{stdio:['ignore','ignore','pipe'],windowsHide:true});
  cdp=await CDPClient.connect(await waitForEndpoint(proc,30000));proc.stderr.resume();
  const runtime=await cdp.send('Browser.getVersion');assert.equal(runtime.product.split('/')[1],version.version);
  const {targetId}=await cdp.send('Target.createTarget',{url:'about:blank'});
  const {sessionId}=await cdp.send('Target.attachToTarget',{targetId,flatten:true});
  const {result,exceptionDetails}=await cdp.send('Runtime.evaluate',{returnByValue:true,expression:`(()=>{
    const c=document.createElement('canvas');c.width=4;c.height=4;const ctx=c.getContext('2d');ctx.fillStyle='rgb(80,100,120)';ctx.fillRect(0,0,4,4);
    const pixels=Array.from(ctx.getImageData(0,0,4,4).data),again=Array.from(ctx.getImageData(0,0,4,4).data);
    const gl=document.createElement('canvas').getContext('webgl');if(!gl)throw new Error('No WebGL context; cannot certify native GPU hooks');
    const ext=gl.getExtension('WEBGL_debug_renderer_info');if(!ext)throw new Error('No debug renderer extension');
    return {pixels,again,vendor:gl.getParameter(gl.VENDOR),renderer:gl.getParameter(gl.RENDERER),unmaskedVendor:gl.getParameter(ext.UNMASKED_VENDOR_WEBGL),unmaskedRenderer:gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),vendorAgain:gl.getParameter(gl.VENDOR)};
  })()`},sessionId);
  if(exceptionDetails)throw new Error(exceptionDetails.exception?.description??exceptionDetails.text);
  const v=result.value;
  assert.equal(v.vendor,'probe-vendor');assert.equal(v.vendorAgain,v.vendor);assert.equal(v.renderer,'probe-renderer');
  assert.equal(v.unmaskedVendor,'probe-unmasked-vendor');assert.equal(v.unmaskedRenderer,'probe-unmasked-renderer');
  assert.deepEqual(v.pixels,v.again);
  for(let i=0;i<v.pixels.length;i+=4){for(let k=0;k<3;k++)assert.equal(Math.abs(v.pixels[i+k]-[80,100,120][k]),1);assert.equal(v.pixels[i+3],255)}
  await writeFile(reportPath,JSON.stringify({schemaVersion:1,version:version.version,sourceCommit:version.sourceCommit,patchSet:version.patchSet,executableSha256:await sha256(executable),engineSha256:await sha256(process.platform==='win32'?join(dirname(executable),'chrome.dll'):executable),capabilities:['canvas-readback','webgl'],verifiedAt:new Date().toISOString()},null,2)+'\n');
  console.log('Native hook verification passed; canvas-readback and WebGL only. Audio remains JS fallback.');
 }finally{
  if(cdp){await cdp.send('Browser.close',{},undefined,3000).catch(()=>{});cdp.close()}
  if(proc&&proc.exitCode===null){proc.kill();await new Promise(r=>{const t=setTimeout(r,2000);proc.once('exit',()=>{clearTimeout(t);r()})})}
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
}
main().catch(e=>{console.error(e);process.exitCode=1});
