const {test}=require('node:test');const assert=require('node:assert/strict');
const {DEVICES,getDevice,CHROMIUM_VERSION,CHROMIUM_MAJOR}=require('../../dist');
const {parseRuntimeIdentity,resolveDeviceProfile}=require('../../dist/runtime-identity');
const {defaultDevice}=require('../../dist/browser');
const runtime=parseRuntimeIdentity({product:`Chrome/${CHROMIUM_VERSION}`,protocolVersion:'1.3'});
test('all Chromium templates resolve every version surface from the actual engine',()=>{
 for(const [name,p]of Object.entries(DEVICES)){
  const before=JSON.stringify(p),r=resolveDeviceProfile(getDevice(name),runtime,'en-US');
  assert.equal(r.device.fullVersion,CHROMIUM_VERSION);assert.equal(r.device.brandVersion,CHROMIUM_MAJOR);
  if(p.browserFamily!=='safari'){
   assert.match(r.device.userAgent,new RegExp(`Chrome/${CHROMIUM_MAJOR}\\.0\\.0\\.0`));
   assert.equal(r.metadata.fullVersionList.find(x=>x.brand==='Chromium').version,CHROMIUM_VERSION);
   assert.ok(r.metadata.brands.every(x=>x.brand!=='HeadlessChrome'));
  }else{assert.equal(r.device.userAgent,p.userAgent);assert.equal(r.metadata,undefined)}
  assert.equal(JSON.stringify(p),before);
 }
});
test('host defaults and explicit devices are independent',()=>{
 assert.equal(defaultDevice('linux'),'Desktop Linux');assert.equal(defaultDevice('win32'),'Desktop Win');
 const win=resolveDeviceProfile(getDevice('Desktop Win'),runtime,'en-US');assert.equal(win.metadata.platform,'Windows');
 const linux=resolveDeviceProfile(getDevice('Desktop Linux'),runtime,'en-US');assert.equal(linux.metadata.platformVersion,'');
 const mac=resolveDeviceProfile(getDevice('Desktop Mac'),runtime,'en-US');assert.equal(mac.metadata.architecture,'arm');
 const a=getDevice('Pixel 7');a.screen.width=1;assert.notEqual(getDevice('Pixel 7').screen.width,1);
});
test('custom UA and client hints are never silently overwritten',()=>{
 const p=getDevice('Desktop Win'),ua=p.userAgent+' App/1';
 assert.equal(resolveDeviceProfile(p,runtime,'en-US',{userAgent:ua}).device.userAgent,ua);
 const old=ua.replace(`Chrome/${CHROMIUM_MAJOR}.`,'Chrome/148.');
 assert.throws(()=>resolveDeviceProfile(p,runtime,'en-US',{userAgent:old}),/UA version differs/);
 const manual=resolveDeviceProfile(p,runtime,'en-US',{userAgent:old,versionPolicy:'manual'});
 assert.equal(manual.device.userAgent,old);assert.ok(manual.warnings.length);
 assert.throws(()=>resolveDeviceProfile(p,runtime,'en-US',{userAgentMetadata:{brands:[{brand:'Chromium',version:'148'}]}}),/UA-CH major/);
 const custom=resolveDeviceProfile(p,runtime,'en-US',{userAgentMetadata:{platformVersion:'15.0.0'}});
 assert.equal(custom.metadata.platformVersion,'15.0.0');
 assert.throws(()=>resolveDeviceProfile(getDevice('Desktop Linux'),runtime,'en-US',{userAgent:p.userAgent}),/operating system conflicts/);
 const template=getDevice('Desktop Win');template.userAgentMetadata={platformVersion:'15.0.0'};
 assert.equal(resolveDeviceProfile(template,runtime,'en-US',{userAgentMetadata:{model:'Custom'}}).metadata.platformVersion,'15.0.0');
});
test('external executable patch versions are reflected, not overwritten by the pin',()=>{
 const other=parseRuntimeIdentity({product:'HeadlessChrome/158.0.8127.99',protocolVersion:'1.3'});
 assert.equal(resolveDeviceProfile(getDevice('Desktop Win'),other,'en-US').device.fullVersion,'158.0.8127.99');
 assert.throws(()=>parseRuntimeIdentity({product:'Not a browser',protocolVersion:'1'}),/Cannot determine/);
});
test('M158 GREASE matches pinned upstream and Apple build tokens remain intact',()=>{
 const r=resolveDeviceProfile(getDevice('Desktop Win'),runtime,'en-US');
 assert.deepEqual(r.metadata.brands,[{brand:'Chromium',version:'158'},{brand:'Not.A/Brand',version:'24'},{brand:'Google Chrome',version:'158'}]);
 assert.match(getDevice('iPhone 14 Pro').userAgent,/Mobile\/15E148/);
});

test('language preferences preserve native request semantics without duplicate q values',()=>{
 const d=getDevice('Desktop Win');
 assert.equal(resolveDeviceProfile(d,runtime,'en-US',{acceptLanguage:'en-US,en;q=0.9'}).acceptLanguage,'en-US,en');
 assert.throws(()=>resolveDeviceProfile(d,runtime,'en-US',{acceptLanguage:'en-US,en;q=0.8'}),/ordered preference list/);
});
