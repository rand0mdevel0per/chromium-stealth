const fs=require('node:fs/promises');const os=require('node:os');const path=require('node:path');const {createRequire}=require('node:module');const {execFileSync}=require('node:child_process');
async function main(){
 const root=path.resolve(__dirname,'..'),work=await fs.mkdtemp(path.join(os.tmpdir(),'browser-package-smoke-'));
 const npm=process.env.npm_execpath;if(!npm)throw Error('Run through npm run test:package');
 const run=(args,cwd)=>execFileSync(process.execPath,[npm,...args],{cwd,encoding:'utf8'});
 let browser,server;
 try{
  const packed=JSON.parse(run(['pack','--ignore-scripts','--json','--pack-destination',work],root))[0];
  const consumer=path.join(work,'consumer');await fs.mkdir(consumer);await fs.writeFile(path.join(consumer,'package.json'),JSON.stringify({name:'package-smoke',version:'0.0.0',private:true}));
  run(['install','--ignore-scripts','--no-audit','--no-fund',path.join(work,packed.filename)],consumer);
  const cli=run(['exec','--offline','--','schauto','--help'],consumer);if(!cli.includes('schauto install'))throw Error('Installed CLI did not resolve');
  const lib=createRequire(path.join(consumer,'package.json'))('schauto');
  if(lib.CHROMIUM_VERSION!==require('../chromium-version.json').version)throw Error('Packaged engine pin is missing/stale');
  if(process.env.SCHAUTO_TEST_EXECUTABLE){
   const {fixture}=require('../test/fixtures/server.cjs');server=await fixture();
   browser=await lib.Browser.launch({executablePath:process.env.SCHAUTO_TEST_EXECUTABLE,timezone:'Etc/UTC',language:'en-US',sandbox:process.env.SCHAUTO_TEST_NO_SANDBOX!=='1'});
   const page=await(await browser.newContext()).newPage();await page.goto(server.origin);
   if(await page.evaluate(()=>document.querySelector('h1').textContent)!=='Local browser regression')throw Error('Installed package failed real navigation');
   const image=await page.image.screenshot();await fs.mkdir(path.join(root,'test-results'),{recursive:true});
   const imagePath=path.join(root,'test-results',`package-smoke-${Date.now()}.png`);await fs.writeFile(imagePath,image,{flag:'wx'});console.log('Screenshot:',imagePath);
  }
  console.log('Clean tarball import, bundled metadata, CLI and available browser smoke passed');
 }finally{if(browser)await browser.close();if(server)await server.close();await fs.rm(work,{recursive:true,force:true,maxRetries:5,retryDelay:100})}
}
main().catch(error=>{console.error(error);process.exitCode=1});
