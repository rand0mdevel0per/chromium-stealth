const http = require('node:http');
const { once } = require('node:events');
const snapshot = `({ua:navigator.userAgent,platform:navigator.platform,languages:[...navigator.languages],cpu:navigator.hardwareConcurrency,memory:navigator.deviceMemory,touch:navigator.maxTouchPoints,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,brands:navigator.userAgentData?.brands})`;
async function fixture() {
  const requests=[];
  const server=http.createServer((req,res)=>{
    requests.push({url:req.url,headers:{...req.headers}});
    res.setHeader('Accept-CH','Sec-CH-UA-Full-Version-List, Sec-CH-UA-Platform-Version, Sec-CH-UA-Arch, Sec-CH-UA-Bitness, Sec-CH-UA-Model');
    res.setHeader('Cache-Control','no-store');
    if(req.url==='/headers') {res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(req.headers));}
    if(req.url==='/worker.js') {res.setHeader('Content-Type','text/javascript');return res.end(`(async()=>postMessage({...${snapshot},hints:await navigator.userAgentData?.getHighEntropyValues(['fullVersionList','platformVersion','architecture','bitness','model'])}))()`);}
    if(req.url==='/frame') {res.setHeader('Content-Type','text/html');return res.end(`<script>parent.postMessage({frame:${snapshot}},'*')</script>`);}
    if(req.url==='/popup') {res.setHeader('Content-Type','text/html');return res.end(`<script>opener.postMessage({popup:${snapshot}},'*')</script>`);}
    res.setHeader('Content-Type','text/html');
    res.end(`<!doctype html><meta charset="utf-8"><script>window.first=${snapshot};window.observed=[];window.addEventListener('message',e=>observed.push(e.data))</script><h1>Local browser regression</h1><button id="click" onclick="this.textContent='clicked'">click me</button><div style="height:1800px"></div><div id="bottom">bottom element</div>`);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin=`http://127.0.0.1:${server.address().port}`;
  return {server,origin,requests,close:()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve)})};
}
module.exports={fixture,snapshot};
