// Whether a new terminal finds an installed program. With a version manager such as nvm, a
// global package belongs to one version of Node.js, and a new terminal can open another one.
// This only asks your shell. It never changes its settings or those of Node.js.
import {spawn} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname} from 'node:path';
import {short as home} from './project.mjs';

// Starts your shell the way a new terminal does, without what this one added to it.
// Returns {command, node}, each '' when it does not exist, or null when the shell did not answer.
export function askShell(name,{shell=process.env.SHELL,env=process.env,wait=8000}={}){
  if(!shell)return Promise.resolve(null);
  const kept=Object.fromEntries(['HOME','USER','LOGNAME','LANG','TMPDIR','ZDOTDIR'].filter(key=>env[key]).map(key=>[key,env[key]]));
  return new Promise(resolve=>{
    // The settings of a shell can print too, so the answers have a mark.
    const child=spawn(shell,['-l','-i','-c','echo "<command>$(command -v '+name+')"; echo "<node>$(node --version)"; echo "<end>"'],
      {cwd:homedir(),detached:true,stdio:['ignore','pipe','ignore'],env:{...kept,SHELL:shell,TERM:'dumb',DISABLE_AUTO_UPDATE:'true',PATH:'/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'}});
    let text='';
    const end=()=>{
      clearTimeout(timer);
      try{process.kill(-child.pid,'SIGKILL');}catch{}
      const value=mark=>text.match(RegExp('<'+mark+'>(.*)'))?.[1].trim();
      child.stdout.destroy();resolve(text.includes('<end>')?{command:value('command')||'',node:(value('node')||'').replace(/^v/,'')}:null);
    };
    const timer=setTimeout(end,wait);
    child.stdout.setEncoding('utf8').on('data',part=>{text+=part;if(text.includes('<end>'))end();});
    child.on('error',end);child.on('close',end);
  });
}

const real=file=>{try{return realpathSync(file);}catch{return file;}};
// What to do when a new terminal does not run the program at the given place. Returns
// {problem, fix, short}, or null when all is well or the shell did not answer.
export function notFound(name,file,answer,{node=process.versions.node}={}){
  if(!answer||real(answer.command)===real(file))return null;
  if(answer.command)return {problem:'A new terminal runs another copy: '+home(answer.command),fix:'Remove that copy, or put '+home(dirname(file))+' before it in your PATH.',short:'a new terminal runs another copy'};
  if(/[/\\]\.?nvm[/\\]/.test(file)){
    const major=node.split('.')[0];
    return {problem:'A new terminal does not find '+name+'. It uses '+(answer.node?'Node.js '+answer.node:'no Node.js')+', and this was installed for '+node+'.',
      fix:'Make this version the one of new terminals: nvm alias default '+major+'\nProjects without an .nvmrc then use it too. To choose it only in one terminal: nvm use '+major,short:'new terminals need: nvm alias default '+major};
  }
  return {problem:'A new terminal does not find '+name+'.',fix:'Add '+home(dirname(file))+' to the PATH of your shell.',short:'a new terminal does not find '+name};
}
