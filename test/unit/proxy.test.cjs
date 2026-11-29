const {test}=require('node:test');const assert=require('node:assert/strict');const http=require('node:http');const net=require('node:net');const {once}=require('node:events');
const {prepareProxy}=require('../../dist/proxy');const {tryProvider}=require('../../dist/geo-resolver');const {ProxyAgent}=require('proxy-agent');
async function listen(server){server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port}
const close=server=>new Promise(r=>server.close(r));
test('unauthenticated proxies stay native and invalid schemes fail clearly',async()=>{const p=await prepareProxy('socks5://127.0.0.1:1080');assert.equal(p.server,'socks5://127.0.0.1:1080');await p.close();await assert.rejects(prepareProxy('ftp://127.0.0.1'),/scheme/)});
test('authenticated HTTP proxy CONNECT tunnels preserve opaque bytes',async()=>{
 const echo=net.createServer(socket=>socket.pipe(socket));const echoPort=await listen(echo);
 const upstream=http.createServer();let authenticated=false;
 upstream.on('connect',(req,client,head)=>{authenticated=req.headers['proxy-authorization']==='Basic '+Buffer.from('fixture:password').toString('base64');if(!authenticated)return client.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');const remote=net.connect(echoPort,'127.0.0.1',()=>{client.write('HTTP/1.1 200 OK\r\n\r\n');if(head.length)remote.write(head);client.pipe(remote);remote.pipe(client)});client.on('close',()=>remote.destroy());remote.on('close',()=>client.destroy());});
 const port=await listen(upstream);const bridge=await prepareProxy(`http://fixture:password@127.0.0.1:${port}`);let socket;
 try{const url=new URL(bridge.server);const result=await new Promise((resolve,reject)=>{const req=http.request({host:url.hostname,port:url.port,method:'CONNECT',path:`127.0.0.1:${echoPort}`});req.on('connect',(_r,s)=>resolve(s));req.on('error',reject);req.end()});socket=result;const data=once(socket,'data');socket.write(Buffer.from([0,1,2,255,13,10]));assert.deepEqual((await data)[0],Buffer.from([0,1,2,255,13,10]));assert.ok(authenticated)}finally{socket?.destroy();await bridge.close();await close(upstream);await close(echo)}
});
test('geo lookup uses the selected proxy rather than the host fetch route',async()=>{
 let requested;
 const proxy=http.createServer((req,res)=>{requested=req.url;res.setHeader('Content-Type','application/json');res.end('{"countryCode":"JP"}')});
 const port=await listen(proxy);const agent=new ProxyAgent({getProxyForUrl:()=>`http://127.0.0.1:${port}`});
 try{const data=await tryProvider('http://geo.invalid/check',agent,1000);assert.equal(data.countryCode,'JP');assert.equal(requested,'http://geo.invalid/check')}finally{agent.destroy();await close(proxy)}
});
test('authenticated SOCKS5 CONNECT negotiates credentials and preserves tunnel bytes',async()=>{
 const echo=net.createServer(s=>s.pipe(s));const destPort=await listen(echo);let credentials;
 const socks=net.createServer(client=>{
  let data=Buffer.alloc(0),phase=0,remote;
  const handle=chunk=>{
   data=Buffer.concat([data,chunk]);
   if(phase===0&&data.length>=2&&data.length>=2+data[1]){data=data.subarray(2+data[1]);client.write(Buffer.from([5,2]));phase=1;}
   if(phase===1&&data.length>=2){const ulen=data[1];if(data.length<3+ulen)return;const plen=data[2+ulen];if(data.length<3+ulen+plen)return;credentials=[data.subarray(2,2+ulen).toString(),data.subarray(3+ulen,3+ulen+plen).toString()];data=data.subarray(3+ulen+plen);client.write(Buffer.from([1,0]));phase=2;}
   if(phase===2&&data.length>=5){const size=data[3]===1?10:data[3]===3?7+data[4]:22;if(data.length<size)return;assert.equal(data.readUInt16BE(size-2),destPort);data=data.subarray(size);phase=3;remote=net.connect(destPort,'127.0.0.1',()=>{client.removeListener('data',handle);client.write(Buffer.from([5,0,0,1,127,0,0,1,0,0]));if(data.length)remote.write(data);client.pipe(remote);remote.pipe(client)});remote.on('error',()=>client.destroy());remote.on('close',()=>client.destroy());}
  };
  client.on('data',handle);client.on('error',()=>{});client.on('close',()=>remote?.destroy());
 });
 const port=await listen(socks),bridge=await prepareProxy(`socks5://fixture:password@127.0.0.1:${port}`);let socket;
 try{const url=new URL(bridge.server);socket=await new Promise((resolve,reject)=>{const req=http.request({host:url.hostname,port:url.port,method:'CONNECT',path:`127.0.0.1:${destPort}`});req.on('connect',(_r,s)=>resolve(s));req.on('error',reject);req.end()});const incoming=once(socket,'data');socket.write('opaque browser payload');assert.equal((await incoming)[0].toString(),'opaque browser payload');assert.deepEqual(credentials,['fixture','password']);}finally{socket?.destroy();await bridge.close();await close(socks);await close(echo)}
});
test('plain HTTP forwarding keeps browser header names and values',async()=>{
 let observed;
 const upstream=http.createServer((req,res)=>{observed=req.rawHeaders;res.end('ok')});const port=await listen(upstream);
 const bridge=await prepareProxy(`http://fixture:password@127.0.0.1:${port}`);
 try{const url=new URL(bridge.server);const body=await new Promise((resolve,reject)=>{http.get({host:url.hostname,port:url.port,path:'http://fixture.invalid/path',headers:{'X-Browser-Case':'kept','Accept-Language':'en-US,en;q=0.9'}},res=>{let s='';res.on('data',x=>s+=x);res.on('end',()=>resolve(s))}).on('error',reject)});assert.equal(body,'ok');assert.ok(observed.includes('X-Browser-Case'));assert.ok(observed.includes('kept'));assert.ok(observed.includes('en-US,en;q=0.9'))}finally{await bridge.close();upstream.closeAllConnections();await close(upstream)}
});
test('closing the bridge cancels an unfinished SOCKS handshake',async()=>{
 const clients=new Set();const upstream=net.createServer(s=>{clients.add(s);s.on('close',()=>clients.delete(s));s.on('error',()=>{});s.resume()});const port=await listen(upstream);
 const bridge=await prepareProxy(`socks5://fixture:password@127.0.0.1:${port}`);const url=new URL(bridge.server);
 const connected=once(upstream,'connection');const request=http.request({host:url.hostname,port:url.port,method:'CONNECT',path:'fixture.invalid:443'});request.on('error',()=>{});request.end();
 try{await connected;const closing=bridge.close();await Promise.race([closing,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error('Bridge close hung')),1000);t.unref()})]);assert.ok(true)}finally{request.destroy();await bridge.close();for(const s of clients)s.destroy();await close(upstream)}
});
