// Runs an explicitly supplied, reviewed scenario against an authorized normal-mode site.
// No Turnstile tokens, secrets or raw browser headers are persisted by this runner.
const fs=require('node:fs/promises');const path=require('node:path');const {execFileSync}=require('node:child_process');
async function main(){
 const [scenarioPath,label,reportPath]=process.argv.slice(2);
 const declared=process.env.SCHAUTO_AUTHORIZED_TEST_ORIGIN;
 if(!scenarioPath||!['baseline','candidate'].includes(label)||!reportPath||!declared||!process.env.SCHAUTO_TEST_EXECUTABLE)throw Error('Usage: SCHAUTO_AUTHORIZED_TEST_ORIGIN=https://owned.test SCHAUTO_TEST_EXECUTABLE=... node test/acceptance/run.cjs SCENARIO.cjs baseline|candidate REPORT.json');
 const origin=new URL(declared).origin;
 if(new URL(origin).protocol!=='https:')throw Error('Normal-mode acceptance requires the authorized HTTPS origin');
 const scenario=require(path.resolve(scenarioPath));
 if(typeof scenario.run!=='function'||!scenario.expectedAction)throw Error('Scenario must export run() and expectedAction');
 const library=process.env.SCHAUTO_ACCEPTANCE_PACKAGE?require(path.resolve(process.env.SCHAUTO_ACCEPTANCE_PACKAGE)):require('../../dist');
 const attempts=Number(process.env.SCHAUTO_ACCEPTANCE_ATTEMPTS||3);
 if(!Number.isInteger(attempts)||attempts<1||attempts>10)throw Error('Acceptance attempts must be 1..10');
 const results=[];
 for(let attempt=1;attempt<=attempts;attempt++){
  let browser;
  try{
   browser=await library.Browser.launch({...scenario.launchOptions,executablePath:process.env.SCHAUTO_TEST_EXECUTABLE});
   const result=await scenario.run({browser,origin});
   // The scenario must obtain these from its real backend, not the widget callback.
   const verification=result?.serverVerification;
   const passed=verification?.success===true&&verification.hostname===new URL(origin).hostname&&verification.action===scenario.expectedAction&&result.businessSuccess===true&&result.requestHeadersVerified===true&&result.normalMode===true;
   results.push({attempt,passed,hostname:verification?.hostname,action:verification?.action,serverVerified:verification?.success===true,businessSuccess:result?.businessSuccess===true,requestHeadersVerified:result?.requestHeadersVerified===true,engineVersion:browser.runtime?.fullVersion??null});
  }catch(error){results.push({attempt,passed:false,errorType:error.name})}
  finally{if(browser)await browser.close()}
 }
 let commit=null,dirty=true;
 try{commit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();dirty=!!execFileSync('git',['status','--porcelain'],{encoding:'utf8'}).trim()}catch{}
 const report={schemaVersion:1,label,origin,commit,dirty,recordedAt:new Date().toISOString(),attempts:results,passed:results.every(x=>x.passed)};
 await fs.mkdir(path.dirname(path.resolve(reportPath)),{recursive:true});
 await fs.writeFile(reportPath,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
 console.log(`${label}: ${results.filter(x=>x.passed).length}/${results.length} verified business flows; report saved`);
 if(!report.passed)process.exitCode=1;
}
main().catch(error=>{console.error(error.message);process.exitCode=1});
