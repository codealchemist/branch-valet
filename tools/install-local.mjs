#!/usr/bin/env node
// npm run install:local
// Packs this checkout as npm would publish it and installs that package globally, to try it
// before a release. It opens nothing. Not part of the package. See docs/development.md.
import {execFile,spawn} from 'node:child_process';
import {mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {askShell,notFound} from '../src/new-terminal.mjs';
import {short} from '../src/project.mjs';
import {NAME,home,inUse,npmOf} from '../src/updates.mjs';

const exec=promisify(execFile),npm=npmOf();
const install=file=>new Promise((resolve,reject)=>{
  const child=spawn(npm,['install','-g','--no-fund','--no-audit',file],{cwd:home,stdio:'inherit'});
  child.on('error',reject);child.on('close',code=>resolve(code??1));
});

async function main(){
  const [root,prefix]=await Promise.all(['root','prefix'].map(async name=>(await exec(npm,[name,'-g'])).stdout.trim())),target=join(root,NAME);
  let copy='';try{copy=realpathSync(target);}catch{}
  // npm link leaves a link to the checkout, which has no files to replace.
  const open=copy&&copy!==home?await inUse({folder:copy}):[];
  if(open.length)throw Error('The installed copy is running '+open.join(', ')+'. Close it or let it finish.');
  const temp=mkdtempSync(join(tmpdir(),NAME+'-')),command=join(prefix,'bin',NAME);
  try{
    console.log('1/3 Packing '+short(home));
    const packed=JSON.parse((await exec(npm,['pack','--json','--pack-destination',temp],{cwd:home,maxBuffer:16<<20})).stdout);
    const {filename,version}=Array.isArray(packed)?packed[0]:Object.values(packed)[0];
    console.log('2/3 Installing '+filename+' in '+short(root));
    if(await install(join(temp,filename)))throw Error('npm did not install it. Its reason is above.');
    console.log('3/3 Checking the command');
    const answer=(await exec(command,['--version'],{cwd:temp})).stdout.trim();
    if(answer!==version||JSON.parse(readFileSync(join(target,'package.json'),'utf8')).version!==version)throw Error('The installed command answers '+(answer||'nothing')+' in place of '+version+'.');
    const shell=await askShell(NAME),missing=notFound(NAME,command,shell);
    if(missing)console.log('\n! BranchValet '+version+' is installed, but not ready to use.\n'+missing.problem+'\n'+missing.fix);
    else console.log('\n✓ BranchValet '+version+' is installed.'+(shell?' A new terminal finds it.':' Your shell did not say whether a new terminal finds it.')+'\nTo try it, go into a repository and run: '+NAME);
  }finally{rmSync(temp,{recursive:true,force:true});}
}
main().catch(error=>{console.error('\n✗ It was not installed. '+(error.stderr||error.message).trim());process.exitCode=1;});
