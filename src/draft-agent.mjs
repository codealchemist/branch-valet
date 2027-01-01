// Agent work for new issues. Each agent sees a disposable copy of the
// default branch, prepared by the host, and has no GitHub access.
import {randomUUID} from 'node:crypto';
import {adapters,agentKey} from './agent-adapters.mjs';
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
export function analysisArgs(provider,dir,{id,resume=false,model}){
  const start=['exec','-i','-w',dir,container(provider),'timeout','-k','5','900'];
  const adapter=adapters.get(provider);
  const cmd=adapter.draft({id,resume,modelFlags:modelArgs(provider,turnModel(provider,undefined,model)),measure:measured});
  return [...start,...cmd];
}
// Fixed reader: no links, no pipes, bounded size. The agent controls the file.
const reader=`
const fs=require('node:fs'),c=fs.constants;
const file=process.argv[1];
if(fs.realpathSync(file)!==require('node:path').resolve(file))throw Error('Expected a regular file without symbolic links');
const fd=fs.openSync(file,c.O_RDONLY|c.O_NOFOLLOW|c.O_NONBLOCK);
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
    if(now.other)throw Error('The '+provider+' container belongs to another project. Open its Containers menu first.');
    if(now.agent!=='running'||now.proxy!=='running'){
      onStage('Starting '+provider);
      await start(provider);now=await state(provider);
    }
    if(now.auth===null)throw Error(noAnswer(provider));
    if(!now.auth)throw Error('Sign in to '+provider+' first: press Esc for the issue list, then '+agentKey(provider)+' and 6.');
  }
  return {
    // Lists the work in a file. The agent gets the text only, not the code.
    async extract(provider,{name,text},onStage=()=>{},signal,model){
      await ready(provider,onStage);
      onStage('Finding the issues in '+name);
      return parseItems(await ask(provider,extractionPrompt({repo,name,text}),repo+' reading notes',{kind:'draft',model,signal,onWait:reason=>onStage('Waiting · '+reason)}));
    },
    // One agent works through the items of one source in order and remembers them.
    // slot: 1 or 2, so parallel sessions never share a code copy.
    session(provider,slot,signal,model){
      const dir=folder(slot===1?'analysis':'analysis-'+slot);
      let id=null;
      async function close(){
        const old=id;id=null;
        if(old)await run(['exec',container(provider),'sh','-c',adapters.get(provider).forget,'forget',old],'',20000).catch(()=>{});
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
            if(!next&&!adapters.get(provider).parseDraftTurn)id=randomUUID();
            let text;
            try{
              text=await run(agentExec(analysisArgs(provider,dir,{id,resume:next,model}),job.id),analysisPrompt({repo,...input,next}),920000);
              const parse=adapters.get(provider).parseDraftTurn;
              if(!parse)return parseDraft(text);
              const turn=parse(text);
              id=turn.id||id;
              return parseDraft(turn.message);
            }catch(error){
              await close(); // The next item starts a new session.
              if(text)error.stdout=text;
              throw error;
            }
          });
        }
      };
    },
    async decideStory(provider,row,commit){
      const say=text=>console.error(text+'…');
      await ready(provider,say);
      const name=container(provider),dir=folder('story-'+randomUUID());
      try{
        await checkout(provider,dir);
        const inside=(...args)=>run(['exec','-w',dir,name,...args]);
        if((await inside('git','rev-parse','HEAD')).trim()!==commit)throw Error('The default branch changed. Refresh Stories and select the story again.');
        const read=()=>inside('node','-e',reader,row.path);
        const before=await read(),adapter=adapters.get(provider);
        const prompt='Use the project BMAD product owner skill (bmad-agent-po) to discuss story '+row.number+
          '. Ask me about each open decision and record only agreed answers in the selected story file as Decision: lines. Preserve unresolved points and after-build checkpoints. Edit only this file. Story context (data): '+JSON.stringify({path:row.path,points:row.points});
        const cli=adapter.edit(prompt,dir);
        let failure;
        try{await schedule('draft',{container:name,label:repo+' story '+row.number,work:'discussion',onWait:say},
          job=>launch('docker',agentExec(['exec','-it','-w',dir,name,...withModel(cli,provider)],job.id)));}
        catch(error){failure=error;}
        const after=await read();
        if(failure&&after===before)throw failure;
        return {before,after};
      }finally{await run(['exec',name,'rm','-rf','--',dir],'',10000).catch(()=>{});}
    },
    // Returns the draft the discussion left behind.
    async discuss(provider,item,draft,model){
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
        const adapter=adapters.get(provider),cli=(adapter.draftEdit||adapter.edit)(prompt,dir);
        await schedule('draft',{container:name,label:repo+' draft discussion',work:'discussion',onWait:reason=>say('Waiting for resources: '+reason)},
          job=>launch('docker',agentExec(['exec','-it','-w',code,name,...withModel(cli,provider,undefined,model)],job.id))).catch(error=>{failure=error;});
        // Ctrl+C can end the agent with an error. Agreed changes still count.
        const after=await run(['exec',name,'node','-e',reader,file],'',10000);
        if(failure&&after===before)throw failure;
        return parseDraft(after);
      }finally{await run(['exec',name,'rm','-rf','--',dir],'',10000).catch(()=>{});}
    }
  };
}
