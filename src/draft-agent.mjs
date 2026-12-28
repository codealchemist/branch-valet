// Agent work for new issues. Each agent sees a disposable copy of the
// default branch, prepared by the host, and has no GitHub access.
import {randomUUID} from 'node:crypto';
import {gitTransport} from './git-transport.mjs';
import {container,control,interactive,status} from './pr-runtime.mjs';
import {consult,docker} from './pr-workers.mjs';
import {agentExec,resources} from './resource-scheduler.mjs';
import {noAnswer} from './sign-in.mjs';
import {repoKey} from './task-output.mjs';
import {modelArgs,turnModel,withModel} from './agent-models.mjs';
import {analysisPrompt,discussionPrompt,extractionPrompt,parseDraft,parseItems} from './issue-drafts.mjs';
import {measured} from './usage.mjs';

// One turn of a read-only session. session.resume continues an earlier turn.
export function analysisArgs(provider,dir,{id,resume=false}){
  const start=['exec','-i','-w',dir,container(provider),'timeout','-k','5','900'];
  if(provider==='claude')return [...start,...measured(withModel(['claude','-p','--tools','Read,Grep,Glob',resume?'--resume':'--session-id',id],provider))];
  // Prints events. Only the session id, messages and errors leave the container.
  return [...start,'bash','-c','set -o pipefail; $(command -v agent-usage) codex exec "$@" | grep -E \'"type":"(thread.started|agent_message|error|turn.failed)"\'','codex',
    ...modelArgs(provider,turnModel(provider)),'--sandbox','read-only','-c','approval_policy="never"',...(resume?['resume','--json',id]:['--json']),'-'];
}
export function codexTurn(text){
  let id,message='';
  for(const line of String(text).split('\n')){
    let event;
    try{event=JSON.parse(line);}catch{continue;}
    if(event?.type==='thread.started')id=event.thread_id;
    if(event?.item?.type==='agent_message')message=event.item.text;
  }
  return {id,message};
}
const forget={
  claude:'find /home/agent/.claude/projects -depth -name "$1*" -exec rm -rf {} +',
  codex:'codex delete "$1" --force'
};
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
    if(now.auth===null)throw Error(noAnswer(provider));
    if(!now.auth)throw Error('Sign in to '+provider+' first: press Esc for the issue list, then '+(provider==='claude'?'c':'C')+' and 6.');
  }
  return {
    // Lists the work in a file. The agent gets the text only, not the code.
    async extract(provider,{name,text},onStage=()=>{},signal){
      await ready(provider,onStage);
      onStage('Finding the issues in '+name);
      return parseItems(await ask(provider,extractionPrompt({repo,name,text}),repo+' reading notes',{kind:'draft',signal,onWait:reason=>onStage('Waiting · '+reason)}));
    },
    // One agent works through the items of one source in order and remembers them.
    // slot: 1 or 2, so parallel sessions never share a code copy.
    session(provider,slot,signal){
      const dir=folder(slot===1?'analysis':'analysis-'+slot);
      let id=null;
      async function close(){
        const old=id;id=null;
        if(old)await run(['exec',container(provider),'sh','-c',forget[provider],'forget',old],'',20000).catch(()=>{});
      }
      return {
        close,
        async prepare(onStage=()=>{}){
          await ready(provider,onStage);
          onStage('Updating the code copy');
          await checkout(provider,dir);
        },
        async analyze(input,onStage=()=>{}){
          const next=Boolean(id);
          return schedule('draft',{container:container(provider),label:repo+' issue draft',work:'draft',signal,onWait:reason=>onStage('Waiting · '+reason)},async job=>{
            onStage(next?'Next item, same session':'Reading the code');
            if(!next&&provider==='claude')id=randomUUID();
            try{
              const text=await run(agentExec(analysisArgs(provider,dir,{id,resume:next}),job.id),analysisPrompt({repo,...input,next}),920000);
              if(provider==='claude')return parseDraft(text);
              const turn=codexTurn(text);
              id=turn.id||id;
              return parseDraft(turn.message);
            }catch(error){await close();throw error;} // The next item starts a new session.
          });
        }
      };
    },
    // Returns the draft the discussion left behind.
    async discuss(provider,item,draft){
      const say=text=>console.error(text+'…');
      await ready(provider,say);
      say('Updating the code copy');
      await checkout(provider,folder('discussion'));
      let failure;
      const name=container(provider),dir='/tmp/draft-'+randomUUID(),file=dir+'/draft.json',code=folder('discussion');
      await run(['exec',name,'mkdir','-m','700',dir]);
      try{
        const before=JSON.stringify({todo:item.text,...draft},null,2);
        await run(['exec','-i',name,'sh','-c','cat > "$1"','write',file],before,30000);
        const prompt=discussionPrompt({repo,item,dir});
        const cli=provider==='claude'?['claude','--dangerously-skip-permissions','--',prompt]:
          ['codex','--sandbox','workspace-write','--ask-for-approval','never','-c','sandbox_workspace_write.writable_roots='+JSON.stringify([dir]),prompt];
        await schedule('draft',{container:name,label:repo+' draft discussion',work:'discussion',onWait:reason=>say('Waiting for resources: '+reason)},
          job=>launch('docker',agentExec(['exec','-it','-w',code,name,...withModel(cli,provider)],job.id))).catch(error=>{failure=error;});
        // Ctrl+C can end the agent with an error. Agreed changes still count.
        const after=await run(['exec',name,'node','-e',reader,file],'',10000);
        if(failure&&after===before)throw failure;
        return parseDraft(after);
      }finally{await run(['exec',name,'rm','-rf','--',dir],'',10000).catch(()=>{});}
    }
  };
}
