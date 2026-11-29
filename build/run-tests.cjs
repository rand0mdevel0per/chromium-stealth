// Explicit file arguments work on Windows cmd.exe and Node 18 (no shell globs).
const fs=require('node:fs');const path=require('node:path');const {spawnSync}=require('node:child_process');
const kind=process.argv[2];if(!['unit','integration'].includes(kind))throw Error('Expected unit or integration');
if(kind==='integration'&&!process.env.SCHAUTO_TEST_EXECUTABLE)throw Error('SCHAUTO_TEST_EXECUTABLE is required; real-browser tests must not silently skip');
const dir=path.resolve(__dirname,'../test',kind);const files=fs.readdirSync(dir).filter(f=>f.endsWith('.test.cjs')).sort().map(f=>path.join(dir,f));
if(!files.length)throw Error('No test files found');
const r=spawnSync(process.execPath,['--test',...files],{stdio:'inherit'});if(r.error)throw r.error;process.exitCode=r.status??1;
