// Shows the state of the work as one label on GitHub: on the pull request, or on
// the issue while there is none. The change can wake Claude Duet. Off until you
// turn it on for a repository. Nothing in BranchValet reads these labels back.
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {allWaiting,live} from './bridge-state.mjs';
import {gh} from './pr-github.mjs';
import {alive,locked} from './resource-registry.mjs';

// Everyone can read these on a public repository. They never say why work
// stopped: a label for each reason would announce findings before their fix.
export const VALET=[
  {name:'valet:working',color:'D29922',description:'BranchValet: an agent is working on it.'},
  {name:'valet:checking',color:'1F6FEB',description:'BranchValet: checks, tests or a push are running.'},
  {name:'valet:reviewing',color:'8250DF',description:'BranchValet: a review is running.'},
  {name:'valet:idle',color:'6E7781',description:'BranchValet: nothing is running or blocked.'},
  {name:'valet:needs-you',color:'D93F0B',description:'BranchValet: it needs its owner to continue.'},
  {name:'valet:ready-to-merge',color:'0E8A16',description:'BranchValet: reviewed and ready to merge.'}
];
const NAMES=VALET.map(label=>label.name);
const CALM=30000,RETRY=60000,LEASE=300000;

const running=(record,...names)=>record.steps.some(step=>step.status==='running'&&names.includes(step.name));
function pullLabel(pr,issues){
  const does=issues.map(issue=>issue.running);
  if(does.some(work=>['work','discussion'].includes(work))||running(pr,'Changes requested','Merge'))return 'working';
  if(does.includes('review')||running(pr,'Review'))return 'reviewing';
  if(running(pr,'Privacy','Security','Privacy and security','Tests','Push'))return 'checking';
  // Requested changes that wait for nobody go back to the agent by themselves.
  return pr.running||pr.steps.some(step=>step.name==='Review'&&step.status==='failed')?'working':'idle';
}
function issueLabel(issue){
  if(issue.running==='review')return 'reviewing';
  if(issue.running)return issue.running==='work'&&running(issue,'Verification','Publication')?'checking':'working';
  return issue.status==='in-progress'?'idle':undefined;
}

// The label of every item of a repository, from the parts of status.json:
// {'pr 31':{label,waits}}. waits identifies the stops, to tell a new one apart.
// Returns null when no open console knows the repository.
export function labelsFor(consoles,repo,now=Date.now()){
  const parts=consoles.filter(part=>part.repo===repo&&live(part,now));
  if(!parts.length)return null;
  // PR Dispatcher does not know the issues, so without the Issues console they stay as they are.
  const knowsIssues=parts.some(part=>part.console==='issues');
  const issues=parts.flatMap(part=>part.issues).filter(item=>item.number),pulls=new Map();
  for(const pr of parts.flatMap(part=>part.pullRequests).filter(item=>item.number))pulls.set(pr.number,[...(pulls.get(pr.number)||[]),pr]);
  const pullsOf=number=>[...pulls].filter(([,records])=>records.some(pr=>pr.issues.includes(number))).map(([id])=>id);
  const stops=new Map(),found={};
  for(const item of allWaiting(parts,now).filter(item=>item.number&&item.on!=='story')){
    const on=item.on==='pr'?[item.number]:pullsOf(item.number);
    for(const key of on.length?on.map(id=>'pr '+id):['issue '+item.number])stops.set(key,[...(stops.get(key)||[]),item]);
  }
  const put=(key,label)=>{
    const items=stops.get(key)||[];
    if(items.length)label=items.every(item=>item.kind==='merge')?'ready-to-merge':'needs-you';
    if(label)found[key]={label:'valet:'+label,waits:items.map(item=>item.waitId).sort()};
  };
  // Both consoles can list a pull request, and each only sees its own work.
  const order=['working','reviewing','checking','idle'];
  for(const [number,records] of pulls){
    const linked=issues.filter(issue=>records.some(pr=>pr.issues.includes(issue.number)));
    put('pr '+number,order[Math.min(...records.map(pr=>order.indexOf(pullLabel(pr,linked))))]);
  }
  for(const issue of issues)if(!pullsOf(issue.number).length)put('issue '+issue.number,issueLabel(issue));
  return {items:found,knowsIssues};
}

export function labelFiles(root){
  const file=join(root,'labels.json');
  const read=()=>{try{return JSON.parse(readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return {};throw e;}};
  return {
    read,
    update:change=>locked(root,temp=>{
      const all=read(),result=change(all);
      writeFileSync(temp,JSON.stringify(all,null,1)+'\n',{mode:0o600});renameSync(temp,file);
      return result;
    },'The label file is busy')
  };
}

export function labelWriter(repo,run=gh){
  let ready;
  async function create(){
    const known=new Set(JSON.parse(await run(['label','list','-R',repo,'--limit','1000','--json','name'])).map(label=>label.name));
    for(const {name,color,description} of VALET)if(!known.has(name))await run(['label','create',name,'-R',repo,'--color',color,'--description',description]);
  }
  // Removing all the others also corrects a label changed by hand.
  return async function write(key,label,{again=false}={}){
    ready||=create().catch(error=>{ready=null;throw error;});
    await ready;
    const [on,number]=key.split(' '),edit=(...args)=>run([on,'edit',number,'-R',repo,...args]);
    // GitHub sends no event for a label that is already there.
    if(again)await edit('--remove-label',label);
    await edit(...(label?['--add-label',label]:[]),'--remove-label',NAMES.filter(name=>name!==label).join(','));
  };
}

// Returns sync(consoles), which a console calls often. It returns at once, and
// writes in the background one item at a time.
export function labelSync({repo,root,enabled,say=()=>{},now=Date.now,write=labelWriter(repo),pid=process.pid}){
  const files=labelFiles(root),since=new Map(),corrected=new Set();
  let busy=null,retry=0,problem='';
  async function round(consoles){
    const wanted=labelsFor(consoles,repo,now());
    if(!wanted)return;
    // One console writes, also when several are open.
    const saved=files.read()[repo],mine=saved?.owner===pid;
    if(saved&&!mine&&now()-saved.seen<LEASE&&alive(saved.owner))return;
    if(!mine||now()-saved.seen>LEASE/5){
      const claimed=await files.update(all=>{
        const old=all[repo];
        if(old&&old.owner!==pid&&now()-old.seen<LEASE&&alive(old.owner))return false;
        all[repo]={items:{},...old,owner:pid,seen:now()};
        return true;
      });
      if(!claimed)return;
    }
    const sent=files.read()[repo].items,keys=new Set([...Object.keys(wanted.items),...Object.keys(sent)]);
    for(const key of since.keys())if(!keys.has(key))since.delete(key);
    for(const key of keys){
      const next=wanted.items[key],last=sent[key];
      if(!next&&key.startsWith('issue ')&&!wanted.knowsIssues)continue;
      const text=JSON.stringify(next||null),seen=since.get(key);
      // A state counts once it holds for a while, so short steps cause no event.
      if(seen?.text!==text){since.set(key,{text,at:now()});continue;}
      if(now()-seen.at<CALM)continue;
      const news=Boolean(next&&last&&next.label===last.label&&next.waits.some(id=>!last.waits.includes(id)));
      if(next&&last?.label===next.label&&!news&&corrected.has(key))continue;
      if(!enabled())return;
      await write(key,next?.label,{again:news});
      corrected.add(key);
      await files.update(all=>{const items=(all[repo]||={items:{},owner:pid,seen:now()}).items;if(next)items[key]=next;else delete items[key];});
    }
  }
  return function sync(consoles){
    if(busy||now()<retry||!enabled())return busy;
    return busy=round(consoles).then(()=>{problem='';},error=>{
      retry=now()+RETRY;
      const text=String(error.message).split('\n')[0].slice(0,120);
      if(text!==problem)say('GitHub labels: '+text);
      problem=text;
    }).finally(()=>{busy=null;});
  };
}

// Takes the labels of a repository off GitHub.
export async function clearLabels(repo,root,write=labelWriter(repo)){
  const files=labelFiles(root);
  for(const key of Object.keys(files.read()[repo]?.items||{})){
    await write(key);
    await files.update(all=>{delete all[repo].items[key];});
  }
}
