// Agent work for new issues. Each agent sees a disposable copy of the
// default branch, prepared by the host, and has no GitHub access.
import {randomUUID} from 'node:crypto';
import {gitTransport} from './git-transport.mjs';
import {container,control,interactive,status} from './pr-runtime.mjs';
import {consult,docker} from './pr-workers.mjs';
import {agentExec,resources} from './resource-scheduler.mjs';
import {repoKey} from './task-output.mjs';
import {analysisPrompt,discussionPrompt,extractionPrompt,parseDraft,parseItems} from './issue-drafts.mjs';

export function analysisArgs(provider,dir){
  return ['exec','-i','-w',dir,container(provider),'timeout','-k','5','900',...(provider==='claude'?
    ['claude','-p','--tools','Read,Grep,Glob','--no-session-persistence']:
    ['codex','exec','--ephemeral','--sandbox','read-only','-'])];
}
// Fixed reader: no links, no pipes, bounded size. The agent controls the file.
const reader=`
const fs=require('node:fs'),c=fs.constants;
const fd=fs.openSync(process.argv[1],c.O_RDONLY|c.O_NOFOLLOW|c.O_NONBLOCK);
if(!fs.fstatSync(fd).isFile())throw Error('Expected a regular file');
const buffer=Buffer.alloc(262145),size=fs.readSync(fd,buffer);
if(size>262144)throw Error('Draft too large');
process.stdout.write(buffer.subarray(0,size));
`;

export function draftAgent(repo,{run=docker,schedule=resources.run,launch=interactive,
  checkout=(provider,dir)=>gitTransport({repo,container:container(provider),dir}).checkout({kind:'read',number:0}),
  state=status,ask=consult,start=provider=>control(provider,'start')}={}){
  // Separate copies, so a discussion never disturbs a running analysis.
  const folder=name=>'/workspace/'+repoKey(repo)+'-todo/'+name;
  async function ready(provider,onStage){
    let now=await state(provider);
    if(now.agent!=='running'||now.proxy!=='running'){
      onStage('Starting '+provider);
      await start(provider);now=await state(provider);
    }
    if(!now.auth)throw Error('Sign in to '+provider+' first: press Esc for the issue list, then '+(provider==='claude'?'c':'C')+' and 6.');
  }
  // One preparation per batch, so every item is read against the same code.
  async function prepare(provider,name,onStage=()=>{}){
    await ready(provider,onStage);
    onStage('Updating the code copy');
    await checkout(provider,folder(name));
  }
  return {
    // Lists the work in a file. The agent gets the text only, not the code.
    async extract(provider,{name,text},onStage=()=>{}){
      await ready(provider,onStage);
      onStage('Finding the issues in '+name);
      return parseItems(await ask(provider,extractionPrompt({repo,name,text}),repo+' reading notes',reason=>onStage('Waiting · '+reason)));
    },
    prepare:(provider,onStage)=>prepare(provider,'analysis',onStage),
    async analyze(provider,input,onStage=()=>{}){
      const prompt=analysisPrompt({repo,...input});
      return schedule('agent',{container:container(provider),label:repo+' issue draft',onWait:reason=>onStage('Waiting · '+reason)},async job=>{
        onStage('Reading the code');
        return parseDraft(await run(agentExec(analysisArgs(provider,folder('analysis')),job.id),prompt,920000));
      });
    },
    // Returns the draft the discussion left behind.
    async discuss(provider,item,draft){
      const say=text=>console.error(text+'…');
      await prepare(provider,'discussion',say);
      let failure;
      const name=container(provider),dir='/tmp/draft-'+randomUUID(),file=dir+'/draft.json',code=folder('discussion');
      await run(['exec',name,'mkdir','-m','700',dir]);
      try{
        const before=JSON.stringify({todo:item.text,...draft},null,2);
        await run(['exec','-i',name,'sh','-c','cat > "$1"','write',file],before,30000);
        const prompt=discussionPrompt({repo,item,dir});
        const cli=provider==='claude'?['claude','--dangerously-skip-permissions','--',prompt]:
          ['codex','--sandbox','workspace-write','--ask-for-approval','never','-c','sandbox_workspace_write.writable_roots='+JSON.stringify([dir]),prompt];
        await schedule('agent',{container:name,label:repo+' draft discussion',onWait:reason=>say('Waiting for resources: '+reason)},
          job=>launch('docker',agentExec(['exec','-it','-w',code,name,...cli],job.id))).catch(error=>{failure=error;});
        // Ctrl+C can end the agent with an error. Agreed changes still count.
        const after=await run(['exec',name,'node','-e',reader,file],'',10000);
        if(failure&&after===before)throw failure;
        return parseDraft(after);
      }finally{await run(['exec',name,'rm','-rf','--',dir],'',10000).catch(()=>{});}
    }
  };
}
