// Publishes what the consoles are doing, in files on this computer. status.json
// holds the current state and events.jsonl the history. Each console replaces
// only its own part. Only the labels of github-labels.mjs leave this computer, for
// the repositories where you turned them on.
import {appendFileSync,mkdirSync,readFileSync,renameSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {locked} from './resource-registry.mjs';
import {allWaiting,changes,consolePart,describeAll,live,screen,storyDecisions,withheld} from './bridge-state.mjs';
import {failures} from './failure.mjs';
import {alertYou} from './alerts.mjs';
import {labelSync} from './github-labels.mjs';
import {actionFiles,actionRunner,outbound,published} from './duet-actions.mjs';
import {stateRoot} from './state-root.mjs';

export const bridgeRoot=()=>join(stateRoot(),'bridge');
const HEARTBEAT=15000,GROUP=30000,ROTATE=1<<20,FORGET=14*86400000;
const readJson=(file,fallback)=>{try{return JSON.parse(readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}};

export function bridgeFiles(root=bridgeRoot()){
  const out=join(root,'out'),status=join(out,'status.json'),events=join(out,'events.jsonl'),older=join(out,'events.1.jsonl');
  const settings=join(root,'settings.json');
  function append(log){
    try{if(statSync(events).size>ROTATE)renameSync(events,older);}catch(e){if(e.code!=='ENOENT')throw e;}
    appendFileSync(events,log.map(record=>JSON.stringify(screen(record))+'\n').join(''),{mode:0o600});
  }
  const lines=file=>{try{return readFileSync(file,'utf8').split('\n').filter(Boolean);}catch(e){if(e.code==='ENOENT')return [];throw e;}};
  return {
    root,
    readStatus:()=>readJson(status,{version:1,consoles:[],waitingOnYou:[]}),
    // Oldest first.
    readEvents(limit=100){
      const recent=lines(events);
      return (recent.length<limit?[...lines(older),...recent]:recent).slice(-limit).map(line=>JSON.parse(line));
    },
    readSettings:()=>({notification:true,sound:true,githubLabels:[],...readJson(settings,{})}),
    saveSettings(change){
      mkdirSync(root,{recursive:true,mode:0o700});
      const temp=settings+'.'+process.pid;
      writeFileSync(temp,JSON.stringify({...this.readSettings(),...change},null,2)+'\n',{mode:0o600});
      renameSync(temp,settings);
    },
    logEvent:record=>locked(root,()=>append([{time:new Date().toISOString(),...record}]),'The status files are busy'),
    // Replaces the part of one console and logs what is different. Returns what
    // waits for you now, and which of it is new.
    publishStatus(part,{startedAt,now=Date.now()}){
      mkdirSync(out,{recursive:true,mode:0o700});
      return locked(root,temp=>{
        const saved=this.readStatus(),at=new Date(now).toISOString(),log=[];
        const mine=item=>item.console===part.console&&item.repo===part.repo,old=saved.consoles.find(mine);
        const others=saved.consoles.filter(item=>!mine(item)&&now-Date.parse(item.heartbeat)<FORGET).map(item=>{
          if(item.closed||live(item,now))return item;
          log.push({time:item.heartbeat,event:'console-closed',console:item.console,repo:item.repo});
          return {...item,closed:true};
        });
        if(old?.startedAt!==startedAt)log.push({time:at,event:'console-opened',console:part.console,repo:part.repo});
        log.push(...changes(old,part).map(({event,...rest})=>({time:at,event,repo:part.repo,...rest})));
        const consoles=[...others,{...part,startedAt,heartbeat:at}],waiting=allWaiting(consoles,now);
        const before=new Set(saved.waitingOnYou.map(item=>item.waitId)),after=new Set(waiting.map(item=>item.waitId));
        const began=waiting.filter(item=>!before.has(item.waitId)),ended=saved.waitingOnYou.filter(item=>!after.has(item.waitId));
        for(const [event,items] of [['waiting-began',began],['waiting-ended',ended]])for(const item of items)log.push({time:at,event,...item});
        writeFileSync(temp,JSON.stringify({version:1,updatedAt:at,consoles,waitingOnYou:waiting},null,1)+'\n',{mode:0o600});
        renameSync(temp,status);
        if(log.length)append(log);
        return {waiting,began,consoles};
      },'The status files are busy');
    }
  };
}

// read returns the input of consolePart, or null while the console still loads.
// actions returns what Duet can ask for now: see offer() in duet-actions.mjs.
// logs gives the checked summaries of the latest jobs: see jobSummaries().
// A problem here never stops a console: it is reported once and tried again.
export function startBridge({read,say=()=>{},changed=()=>{},alert=alertYou,files=bridgeFiles(),now=Date.now,every=1000,labels=labelSync,actions=()=>[],logs=()=>[]}){
  const startedAt=new Date(now()).toISOString(),fresh=new Map();
  let last='',written=0,waiting=[],busy=false,problem='',hidden=0,since=0,consoles=[],sync=null;
  const runner=actionRunner({files:actionFiles(files.root),say,now,log:record=>files.logEvent(record).catch(()=>{})});
  async function tick(){
    if(busy)return;
    busy=true;
    try{
      const input=read();
      if(!input)return;
      const offered=actions(),part={...consolePart(input),...(input.capacity?{capacity:screen(input.capacity)}:{}),actions:offered.filter(item=>!item.derived).map(item=>screen(published(item))),...(input.stories?{decisions:storyDecisions(input.stories,outbound).map(item=>screen(item))}:{}),failures:failures(input).map(item=>screen(JSON.parse(JSON.stringify(item)))),
        logs:logs([...(input.issues||[]).map(item=>({on:'issue',number:item.number,running:item.running})),...(input.pulls||[]).map(item=>({on:'pr',number:item.pr.number,running:item.running}))]).map(item=>screen(item))},text=JSON.stringify(part);
      if(text!==last||now()-written>=HEARTBEAT){
        const result=await files.publishStatus(part,{startedAt,now:now()});
        last=text;written=now();
        const kept=withheld(part);
        if(kept>hidden)say(kept+' status record'+(kept===1?' was':'s were')+' withheld, because the text looks like private data.');
        hidden=kept;
        const seen=JSON.stringify(waiting);
        waiting=result.waiting;consoles=result.consoles;
        if(JSON.stringify(waiting)!==seen)changed();
        if(result.began.length&&!fresh.size)since=now();
        for(const item of result.began)fresh.set(item.waitId,item);
      }
      void runner.tick({console:input.console,repo:input.repo},offered).catch(error=>say('A request from Duet failed: '+error.message));
      // Several stops in a short time become one alert.
      if(fresh.size&&now()-since>=GROUP){
        const items=waiting.filter(item=>fresh.has(item.waitId));
        fresh.clear();
        if(items.length)alert(describeAll(items),files.readSettings());
      }
      sync||=labels({repo:input.repo,root:files.root,say,now,enabled:()=>files.readSettings().githubLabels.includes(input.repo)});
      void sync(consoles);
      problem='';
    }catch(error){
      if(problem!==error.message)say('Status for Duet was not saved: '+error.message);
      problem=error.message;
    }finally{busy=false;}
  }
  const timer=every?setInterval(tick,every):null;
  timer?.unref();
  return {tick,waiting:()=>waiting,stop:()=>clearInterval(timer)};
}

// One line for the top of a console. Empty when nothing waits.
export const waitingLine=items=>items.length?'● Waiting on you ('+items.length+'): '+describeAll(items):'';
