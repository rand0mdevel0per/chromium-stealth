const {test}=require('node:test');const assert=require('node:assert/strict');
const {once,EventEmitter}=require('node:events');const {PassThrough}=require('node:stream');
const {WebSocketServer}=require('ws');const {CDPClient}=require('../../dist/cdp-client');const {waitForEndpoint}=require('../../dist/browser');
async function socket(){const server=new WebSocketServer({host:'127.0.0.1',port:0});await once(server,'listening');const connected=once(server,'connection');const client=await CDPClient.connect(`ws://127.0.0.1:${server.address().port}`,200);const [peer]=await connected;return{client,peer,close:async()=>{client.close();peer.terminate();await new Promise(r=>server.close(r))}}}
test('CDP times out commands and rejects pending work on disconnect',async()=>{const s=await socket();try{await assert.rejects(s.client.send('Never.replies',{},undefined,20),/timed out/);const p=s.client.send('Pending.command');s.peer.close();await assert.rejects(p,/closed/);await assert.rejects(s.client.send('After.close'),/closed/)}finally{await s.close()}});
test('events dispatch once, unsubscribe, and waiters cancel cleanly',async()=>{const s=await socket();try{let n=0;const off=s.client.on('Example.event',()=>n++);const event=s.client.waitForEvent('Example.event');s.peer.send(JSON.stringify({method:'Example.event',params:{ok:true}}));assert.deepEqual(await event,{ok:true});assert.equal(n,1);off();const a=new AbortController();const waiting=s.client.waitForEvent('Never.event',undefined,1000,a.signal);a.abort();await assert.rejects(waiting,/Cancelled/)}finally{await s.close()}});
test('startup handles split endpoints, spawn failures, early exits and timeout',async()=>{
 const fake=()=>{const p=new EventEmitter();p.stderr=new PassThrough();return p};
 const p=fake(),ready=waitForEndpoint(p,100);p.stderr.write('DevTools list');p.stderr.write('ening on ws://127.0.0.1:9000/devtools/browser/abc\n');assert.match(await ready,/9000/);assert.equal(p.listenerCount('exit'),0);assert.equal(p.stderr.listenerCount('data'),0);
 const missing=fake(),failed=waitForEndpoint(missing,100);missing.emit('error',new Error('ENOENT'));await assert.rejects(failed,/ENOENT/);
 const exited=fake(),early=waitForEndpoint(exited,100);exited.emit('exit',3,null);await assert.rejects(early,/exited before/);
 await assert.rejects(waitForEndpoint(fake(),10),/timed out/);
});

test('Mouse uses touch tap in touchMode and rejects invalid touch coordinates',async()=>{
 const {Mouse}=require('../../dist/mouse');
 const calls=[];const fakeCdp={send:async(m,p)=>{calls.push({m,p});return {}}};
 const touchMouse=new Mouse(fakeCdp,'sess-1',true);
 await assert.rejects(touchMouse.click({x:NaN,y:10}),/Invalid touch coordinates/);
 await touchMouse.click({x:42,y:84});
 assert.deepEqual(calls.map(c=>c.m),['Page.bringToFront','Input.dispatchTouchEvent','Input.dispatchTouchEvent']);
 assert.equal(calls[1].p.type,'touchStart');
 assert.equal(calls[2].p.type,'touchEnd');
});
