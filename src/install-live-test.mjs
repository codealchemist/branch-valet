#!/usr/bin/env node
// Installs a repo-local launcher for BranchValet's disposable manual app test.
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const SCRIPT='.branch-valet/run-in-docker.sh';
const cli=fileURLToPath(new URL('./cli.mjs',import.meta.url));
const shellQuote=value=>"'"+value.replaceAll("'","'\\''")+"'";
export const contents=`#!/bin/sh
set -eu
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
if [ -f ${shellQuote(cli)} ]; then
  exec node ${shellQuote(cli)} -C "$repo" live-test "$@"
fi
if command -v branch-valet >/dev/null 2>&1; then
  exec branch-valet -C "$repo" live-test "$@"
fi
echo 'BranchValet is no longer at its installed path and its command is not in PATH.' >&2
exit 127
`;

export async function install(folder,fs={mkdir,readFile,writeFile}){
  const target=resolve(folder,SCRIPT);
  let prior;
  try{prior=await fs.readFile(target,'utf8');}catch(error){if(error.code!=='ENOENT')throw error;}
  if(prior===contents)return {target,already:true};
  if(prior!==undefined)throw Error(SCRIPT+' already exists with different contents. Move it aside before installing.');
  await fs.mkdir(resolve(folder,'.branch-valet'),{recursive:true});
  await fs.writeFile(target,contents,{mode:0o755,flag:'wx'});
  return {target,already:false};
}

async function main(){
  const folder=resolve(process.argv[2]||process.cwd());
  const {stdin,stdout}=process;
  if(!stdin.isTTY||!stdout.isTTY){console.error('Interactive terminal required.');process.exitCode=2;return;}
  let done=false;
  const paint=()=>stdout.write('\x1b[2J\x1b[HBranchValet · Docker runner\n\nThis adds '+SCRIPT+' to '+folder+'.\n\nRunning the script starts npm run dev in a disposable Docker container and opens the app in a fresh browser profile. Project files ignored by Git and common secret files are left out. npm install scripts are disabled; a temporary proxy permits the dependency builder to reach only the public npm registry. The app container has no internet access or host folders mounted.\n\nThe browser itself still runs on this computer. Its fresh profile and proxy limit exposure, but this is not a separate OS sandbox.\n\n'+(done?'✓ '+SCRIPT+' is ready.':'Enter install   q back to the menu')+'\n');
  function quit(now=false){stdin.off('data',onKey);stdin.setRawMode(false);stdin.pause();stdout.write('\x1b[2J\x1b[H');process.exit(now?130:0);}
  async function onKey(text){
    for(const key of text){
      if(key==='\x03')return quit(true);
      if(key==='q'||key==='\x1b')return quit();
      if(done||!['\r','\n'].includes(key))continue;
      try{await install(folder);done=true;paint();}
      catch(error){stdout.write('\n'+error.message+'\n');}
    }
  }
  stdin.setRawMode(true);stdin.setEncoding('utf8');stdin.resume();stdin.on('data',onKey);paint();
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.message);process.exitCode=1;});
