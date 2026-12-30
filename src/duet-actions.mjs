// What Claude Duet can ask BranchValet to do. A console offers the actions that
// are possible right now, each as one exact line. Duet sends that line, or a
// request in the fixed words of contract(), which the session turns into the line
// that fits. The console gets the line as a file and runs it only if it still
// offers the same one.
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,readdirSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {choose,decide,oneByOne} from './approvals.mjs';
import {CHANGE_TYPES} from './change-types.mjs';
import {repositoryLabels} from './labels.mjs';
import {agentIds as AGENTS} from './agent-adapters.mjs';
import {analystName,analyzer} from './agent-models.mjs';
import {settings} from './settings.mjs';
import {clean,providerName} from './pr-model.mjs';
import {TYPES,detect,redact} from './privacy.mjs';
import {SLOTS} from './agent-capacity.mjs';

const READER=providerName(analyzer.agent)+' '+analystName();
const DETAILS=6000,FINDING=300,EACH=20;
const count=(n,word)=>n+' '+word+(n===1?'':'s');
const PUSHES=' If the checks pass, it pushes and opens or updates the pull request.';
// say(item) is what happens, for the line and for the button. sensitive actions
// need the button. The rest need only the message that carries their line.
const ACTIONS={
  refresh:{say:()=>'Read GitHub and the containers again'},
  pause:{say:()=>'Pause, so that no new work starts'},
  unpause:{say:()=>'Lift the pause, so that work can start again'},
  'auto-off':{say:()=>'Turn Auto Send off'},
  'auto-on':{sensitive:true,say:()=>'Turn Auto Send on, so that agents start work, push it and review it without asking you'},
  release:{say:({repo})=>'Prepare the next release of '+repo+': raise the version, write the changelog and open or update its pull request. Nothing is merged or deployed'},
  'release-tag':{sensitive:true,say:item=>'Tag v'+item.version+' of '+item.repo+' and create its GitHub release, with '+item.missing+' added to its notes because the changelog does not have '+(item.missing.includes(',')?'them':'it')},
  publish:{sensitive:true,say:item=>'Create the GitHub issue of '+on(item)+', with the text of the story as it is'+(item.type?' and type:'+item.type:'')},
  'publish-stories':{sensitive:true,say:({repo,stories})=>'Create the GitHub issues of '+(stories===1?'1 story':stories+' stories')+' of '+repo+', with the text of each story as it is'},
  'test-button':{sensitive:true,say:()=>'Try the confirmation button. Nothing else happens'},
  'containers-start':{say:({agent})=>'Start the containers of '+providerName(agent)},
  'containers-stop':{say:({agent})=>'Stop the containers of '+providerName(agent)},
  'containers-restart':{say:({agent})=>'Restart the containers of '+providerName(agent)},
  start:{say:item=>'Start '+providerName(item.agent)+' on '+on(item)+'.'+(item.routes?' '+READER+' reads it first to choose its model level.':'')+PUSHES},
  resume:{say:item=>'Resume '+providerName(item.agent)+' on '+on(item)+'.'+PUSHES},
  'choose-agent':{say:item=>'Have '+READER+' read '+on(item)+' and set its agent and model level. With Auto Send on, that agent then starts'},
  'choose-type':{say:item=>'Have an agent read '+on(item)+' and set its type for the changelog. It changes nothing else'},
  'choose-types':{say:({repo,issues})=>'Have an agent read '+count(issues,'issue')+' of '+repo+' without a type and set the type of each for the changelog. It changes nothing else'},
  review:{say:item=>'Have '+providerName(item.agent)+' review '+on(item)+' and post the review on GitHub'},
  stop:{say:item=>'Stop the agent that works on '+on(item)+'. Its work is kept and can be resumed'},
  label:{say:item=>(item.add.length?'Put '+item.add.join(' and '):'Take '+item.remove.join(' and '))+(item.add.length?' on ':' off ')+on(item)+(item.add.length&&item.remove.length?', instead of '+item.remove.join(' and '):'')+(item.add.includes('status:ready')?'. With Auto Send on, its agent starts':'')},
  test:{say:item=>'Run the tests of '+on(item)+' in isolation, with a report from '+providerName(item.agent)},
  'post-report':{say:item=>'Post the '+item.role+' report on '+on(item)+' as a public comment'},
  'send-back':{say:item=>'Send '+on(item)+' to '+providerName(item.agent)+' to address its reviews and comments, and push the fixes'},
  push:{say:item=>'Check the unpushed update of '+on(item)+' and push it if everything passes'},
  'check-privacy':{say:item=>'Run the privacy check on the unpushed update of '+on(item)+', without pushing it'},
  'check-security':{say:item=>'Run the security check on the unpushed update of '+on(item)+', and the privacy check first if it has not passed, without pushing it'},
  conflicts:{say:item=>'Have '+providerName(item.agent)+' merge the base branch into '+on(item)+', check the result and '+(item.push?'push it if everything passes':'hold it for you before the push')},
  continue:{say:item=>'Continue '+on(item)+' with your saved decision'},
  accept:{sensitive:true,say:item=>'Accept '+item.what+' in '+on(item)+(item.last?item.after:'. Other findings still wait for your decision')},
  reject:{say:item=>'Reject '+item.what+' in '+on(item)+(item.last?item.after:'. Other findings still wait for your decision')},
  merge:{say:item=>'Merge both versions of '+on(item)+', the one in the checkout and the one on GitHub, and continue'},
  theirs:{sensitive:true,say:item=>'Use the GitHub version of '+on(item)+' and leave out the unpushed commits of the checkout'},
  ours:{sensitive:true,say:item=>'Keep the checkout version of '+on(item)+' and undo what the new commits on GitHub changed'}
};
// A request names the action, where, and the state that Duet last saw:
//   Do resume on issue 12 of owner/name, seen failed.
//   Do publish on story 2.1 of owner/name, seen ready.
const REQUEST=/^Do ((?:add |remove )?[a-z][a-z:-]*)(?: with ([a-z][a-z0-9-]*))? on (?:(?:(issue|PR) (\d+)|(story) (\d+\.\d+[a-z]?)) of )?([\w.-]+\/[\w.-]*[\w-])(?:, seen ([a-z-]+))?\.?$/;
export function parseRequest(line){
  const [,name,agent,kind,number,story,part,repo,seen]=REQUEST.exec(line)||[];
  if(agent&&!AGENTS.includes(agent))return;
  return name&&{name,agent,on:story||kind?.toLowerCase(),number:part||number&&Number(number),repo,seen};
}
export const requestLine=({name,agent,on:kind,number,repo},state)=>'Do '+name+(agent?' with '+agent:'')+' on '+(number?on({on:kind,number,repo})+', seen '+state:repo)+'.';
const nameOf=({action,add=[],remove=[],push,role,type})=>action==='label'?(add.length?'add '+add[0]:'remove '+remove[0]):action==='conflicts'?'conflicts-'+(push?'push':'hold'):action==='publish'&&type?'publish-'+type:action==='post-report'?'post-'+role+'-report':action;
// Where each request usually fits: the state, then the names. The consoles have
// the last word, because a busy agent or a pause also counts.
const FINDINGS=['accept','reject'];
// A story that does not say its type of change needs one of the others.
const PUBLISH=['publish',...CHANGE_TYPES.map(type=>'publish-'+type)];
export const FITS={
  repo:['refresh','pause','unpause','auto-on','auto-off','release','release-tag','publish-stories','choose-types','test-button','containers-start','containers-stop','containers-restart'],
  issue:{new:['add status:ready'],ready:['start','choose-agent','remove status:ready'],failed:['resume'],interrupted:['resume'],'needs-you':['resume'],'in-progress':['resume'],decided:['resume'],'in-review':['review'],
    working:['stop'],reviewing:['stop'],discussing:['stop'],privacy:FINDINGS,security:FINDINGS,packages:FINDINGS,'held-review':FINDINGS,diverged:['merge','theirs','ours'],blocked:[],done:[]},
  pr:{open:['review','test','send-back'],draft:['conflicts-push','conflicts-hold'],'ready-to-merge':['review','test','send-back'],'changes-requested':['send-back','review','test'],'review-comment':['send-back','review','test'],'review-limit':['send-back','review','test'],'tests-failed':['send-back','review','test'],
    'test-changes-needed':['send-back','conflicts-push','conflicts-hold','review','test'],
    conflicts:['conflicts-push','conflicts-hold','send-back','review','test'],failed:['send-back','review','test'],'update-ready':['push','check-privacy','check-security'],'report-ready':['post-test-report','send-back','review','test'],decided:['continue'],
    privacy:FINDINGS,security:FINDINGS,packages:FINDINGS,'held-review':FINDINGS,diverged:['merge','theirs','ours'],working:[]},
  // Only in a project that plans with BMAD.
  story:{ready:PUBLISH,waiting:PUBLISH,decide:[],detail:[],published:[],progress:[],review:[],done:[],check:[]}
};
const LABELS='Any state: add or remove priority:NAME, model:light, model:standard or model:deep, and type:feature, type:fix, type:refactor, type:docs or type:chore, add agent:NAME, and choose-type if "type" is none.';
// The agreement in words, for Duet. It holds nothing about your work.
export function contract(){
  const rows=states=>Object.entries(states).map(([state,names])=>'- '+state+': '+(names.join(', ')||'nothing')).join('\n');
  return `A message to this session runs an action when it has one of these on its own line:
Do ACTION on issue NUMBER of OWNER/REPO, seen STATE.
Do ACTION on PR NUMBER of OWNER/REPO, seen STATE.
Do ACTION on story NUMBER of OWNER/REPO, seen STATE.
Do ACTION on OWNER/REPO.
Add ${AGENTS.map(id=>'"with '+id+'"').join(' or ')} after ACTION when more than one agent could do it. Example: Do resume with ${AGENTS[1]} on issue 12 of owner/name, seen failed.
STATE is the "state" that get_status shows. If it is another one now, nothing runs, and the answer has the current state and the requests that fit.

For the repository: ${FITS.repo.join(', ')}.
For an issue, by state:
${rows(FITS.issue)}
${LABELS}
For a PR, by state:
${rows(FITS.pr)}
For a story, in a project that plans with BMAD ("stories" in get_status), by state:
${rows(FITS.story)}
The type of an issue gives the section of the changelog. choose-types lets an agent set it on every open issue without one.
publish-stories creates the issues of the next ready story of every epic, and publish the one of a single story. A story whose "type" is none does not say its type of change: ask the owner which one it is and send publish-feature, publish-fix, publish-refactor, publish-docs or publish-chore. Do not guess it. A story in decide still needs the owner before it can have an issue. get_decisions gives its open points, and so does the answer to a refused publish. Go through each one with the owner, showing in full what there is to approve, write the answers in the file of the story as Decision: lines, and publish it after that is merged. BranchValet copies the text of the story. Do not create these issues in another way, because then they could be created twice.

How much runs at the same time:
- Each agent takes up to ${SLOTS.development} development jobs and ${SLOTS.review} reviews at a time. The two limits are separate, so a review never holds up development. Issues and PRs count together.
- Development is start, resume, send-back, conflicts, push, check-privacy, check-security and any discussion that can edit. Reviews are review, test and read-only discussions.
- A request over a limit is refused, and the answer says what the agent is doing. Send it again when that ends.
- Work can also wait in line by itself after it starts, when Docker has no memory for it yet.
"capacity" in get_status shows who is busy with what, and what waits in line. Look at it before you ask for several things, and name the agent.

start, resume, send-back, push, conflicts-push and release push to GitHub if the checks pass. release only opens or updates the pull request of the next version. release-tag is only possible when a merged release waits for the owner. review and post-test-report write on GitHub. Tell the owner that before you send one.
${Object.keys(ACTIONS).filter(name=>ACTIONS[name].sensitive).join(', ')} also need a button that the owner presses in the BranchValet Duet session.
If several findings wait, the answer to accept or reject lists one exact line for each choice.`;
}
const on=({on:kind,number,repo})=>({pr:'PR ',story:'story '}[kind]||'issue ')+number+' of '+repo;

// item: {action, on, number, agent, state, details, run}. state is what the action
// depends on, such as a commit, so that a change gives another code. run stays here.
// blocked says why it cannot run now although it fits. Its line stays the same.
export function offer(repo,item){
  const rule=ACTIONS[item.action],effect=rule.say({...item,repo})+'.';
  const text=effect.replace(/\.\.$/,'.'),{run,said,state,derived,blocked,...rest}=item;
  const code=createHash('sha256').update(JSON.stringify([repo,rest,state,text])).digest('hex').slice(0,6).toUpperCase();
  const {action,on,number,agent,details=''}=item;
  return {code,line:'Do '+code+': '+text,action,name:nameOf(item),...(number?{on,number}:{}),...(agent?{agent}:{}),
    ...(rule.sensitive?{button:true,details:details||text}:{}),...(blocked?{blocked}:{run}),said,derived};
}
export const published=({run,said,derived,...item})=>item;

// Text of findings, without keys or personal data. Accepting shows it to you in
// the Claude app, and Anthropic stores it with the conversation.
export function masked(text){
  let out=redact(clean(text)).replace(/\s+/g,' ').trim();
  for(const item of detect(out).reverse())out=out.slice(0,item.index)+'['+TYPES[item.type].label.toLowerCase()+']'+out.slice(item.index+item.value.length);
  // The token rules live in a container that this cannot wait for. Mixed long
  // values are left out instead. Commit ids stay.
  out=out.replace(/[\w-]{24,}/g,value=>/[a-z]/.test(value)&&/[A-Z]/.test(value)&&/\d/.test(value)?'[long value]':value);
  // What two rules only find together is left out as a whole.
  return detect(out).length?'[withheld]':out;
}
// For text that others wrote, such as test output: also breaks what looks like an
// action, so that nobody can send it by mistake.
export const outbound=text=>masked(text).replace(/\bDo (?=[0-9A-F]{6}:|(?:add |remove )?[a-z][a-z:-]*(?: with \w+)? on )/gi,'Do-');
const cut=text=>text.length>FINDING?text.slice(0,FINDING)+'… (cut)':text;
// A key or a credential shows its kind and place. Personal data also a masked start.
const privacyText=item=>{
  const {label,strict}=TYPES[item.type];
  return [label,item.title===label?'':masked(item.title),masked(item.path)+(item.line?', line '+item.line:''),item.commit?'commit '+item.commit.slice(0,10):'',
    item.count>1?'found '+item.count+' times':'',strict?'value not shown':item.preview,item.published?'ALREADY PUBLISHED: revoke or replace it':''].filter(Boolean).join(' · ');
};
const itemText={privacy:privacyText,secrets:privacyText,security:item=>cut(masked(item)),dependencies:item=>item.name+'@'+item.version+(item.dev?' (dev)':'')+' · '+cut(masked(item.reason))};
export const findingText=(kind,item)=>itemText[kind](item);
const WHAT={privacy:'privacy finding',secrets:'security finding',security:'security finding',dependencies:'package'};
const kindOf=item=>TYPES[item.type].label.toLowerCase();
const ITEM={privacy:kindOf,secrets:kindOf,dependencies:item=>item.name+'@'+item.version};
const REFUSE={privacy:'Remove the rejected data.',secrets:'Remove the rejected data.',security:'Fix these findings.',dependencies:'Continue without the declined packages.'};

// The decisions of paused work. store: see approvals.mjs. saved() continues the
// work. posts is true for text that goes on GitHub instead of a push. reject is
// false where a rejection needs a discussion in the terminal.
export function decisions(repo,{on,number,store,saved,posts=false,reject=true}){
  const {pending:p,decision,provider}=store.read();
  if(!p||decision)return [];
  const at={on,number,state:p.id},give=item=>offer(repo,{...at,...item}),agent=providerName(provider||'the agent');
  if(p.kind==='diverged')return ['merge','theirs','ours'].map(choice=>give({action:choice,
    details:ACTIONS[choice].say({on,number,repo})+'.\nCheckout: commit '+String(p.ours).slice(0,10)+'\nGitHub: commit '+String(p.theirs).slice(0,10)+(choice==='theirs'?'\nA backup of the left out commits stays in the checkout until its cleanup after the merge.':choice==='ours'?'\nThe commits of GitHub stay in the history. Nothing is force-pushed.':''),
    run(){choose(store,p.id,choice);return saved();}}));
  const {items}=p,list=items.map(itemText[p.kind]),strict=item=>oneByOne(p.kind)&&TYPES[item.type].strict,key=(item,i)=>item.key||String(i);
  const marks=new Map(Object.entries(p.marks||{})),open=items.map((item,i)=>i).filter(i=>!marks.has(key(items[i],i)));
  const next=posts?'. The text is then posted on GitHub':'. '+agent+' then resumes, and pushes if the checks pass';
  const back=posts?'. The rest of the text is then posted on GitHub':'. '+agent+' then resumes to fix it';
  const warning=oneByOne(p.kind)?'\nAnyone who can read the repository will be able to read it, also in its history.':'';
  function mark(which,value){
    const state=store.read();
    if(state.pending?.id!==p.id||state.decision)throw Error('Request changed.');
    const all=new Map(Object.entries(state.pending.marks||{}));
    for(const i of which)all.set(key(items[i],i),value);
    if(items.some((item,i)=>!all.has(key(item,i)))){state.pending.marks=Object.fromEntries(all);store.save(state);return;}
    const accepted=new Set(items.flatMap((item,i)=>all.get(key(item,i))==='accepted'?[i]:[]));
    decide(store,p.id,accepted,accepted.size===items.length?'':REFUSE[p.kind]);
    return saved();
  }
  const mixed=[...marks.values()].includes('rejected');
  function make(action,which,what){
    const last=which.length===open.length,yes=action==='accept',after=mixed||!yes?back:next;
    const details=[ACTIONS[action].say({on,number,repo,what,last,after})+'.',...(p.sha?['Commit '+p.sha.slice(0,10)]:[]),'',...which.map(i=>(i+1)+'. '+list[i])].join('\n')+warning;
    // Nothing is accepted that the button cannot show.
    if(yes&&details.length>DETAILS)return {on,number,effect:'Accept '+what+' in '+(on==='pr'?'PR ':'issue ')+number,console:'Too long to show on a button. Decide in the console with U.'};
    return give({action,what,last,after,state:[p.id,[...marks],which],details:yes?details:undefined,run:()=>mark(which,yes?'accepted':'rejected')});
  }
  const n=open.length,name=i=>ITEM[p.kind](items[i])+' '+(i+1)+' of '+items.length,all=n===1&&ITEM[p.kind]?name(open[0]):count(n,WHAT[p.kind]);
  const single=n>1&&p.kind!=='security'?open.slice(0,EACH):[];
  // Keys and credentials are accepted one at a time, as in the console.
  return [...(n===1||!open.some(i=>strict(items[i]))?[make('accept',open,all)]:[]),...single.map(i=>make('accept',[i],name(i))),
    ...(reject?[make('reject',open,all),...single.map(i=>make('reject',[i],name(i)))]:[])];
}

// The labels that you can set in the console. The session works out the same list
// from the status, so they are not saved for every issue.
const manual=repositoryLabels(settings.labels).filter(label=>label.manual).map(label=>label.name);
export const manualLabels=labels=>labels.filter(name=>manual.includes(name));
export function labelActions(repo,{number,status,labels=[]},apply){
  const put=(add,remove)=>offer(repo,{action:'label',on:'issue',number,add,remove,derived:true,run:apply&&(()=>apply(number,add,remove))});
  const found=manual.filter(name=>/^(agent|priority|model|type):/.test(name)).map(name=>{
    const family=name.split(':')[0]+':',old=labels.filter(other=>other.startsWith(family)&&other!==name);
    return labels.includes(name)?(old.length||family==='agent:'?null:put([],[name])):put([name],old);
  });
  return [...found,...(!status?[put(['status:ready'],[])]:status==='ready'?[put([],['status:ready'])]:[])].filter(Boolean);
}

// Requests are files: requests/<id>.json from the session, answers/<id>.json from
// the console that took it. Renaming a request takes it, so it runs once.
export function actionFiles(root){
  const requests=join(root,'requests'),answers=join(root,'answers'),names=dir=>{try{return readdirSync(dir).filter(name=>/^[0-9a-f-]{36}\.json$/.test(name));}catch(e){if(e.code==='ENOENT')return [];throw e;}};
  function write(dir,id,value){
    mkdirSync(dir,{recursive:true,mode:0o700});
    const temp=join(dir,id+'.'+process.pid);
    writeFileSync(temp,JSON.stringify(value),{mode:0o600});renameSync(temp,join(dir,id+'.json'));
  }
  const read=(dir,id)=>{try{return JSON.parse(readFileSync(join(dir,id+'.json'),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
  return {
    ask({console:name,repo,line,confirmed=false}){
      for(const file of names(answers))if(Date.now()-statSync(join(answers,file)).mtimeMs>3600000)rmSync(join(answers,file),{force:true});
      const id=randomUUID();
      write(requests,id,{console:name,repo,line,confirmed,at:Date.now()});
      return id;
    },
    // False when a console has it already.
    withdraw(id){try{rmSync(join(requests,id+'.json'));return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}},
    answer:id=>read(answers,id),
    reply:(id,value)=>write(answers,id,value),
    take({console:name,repo}){
      return names(requests).flatMap(file=>{
        const id=file.slice(0,-5),taken=join(requests,id+'.taken');
        let request;
        try{request=read(requests,id);}catch{rmSync(join(requests,file),{force:true});return [];}
        if(request?.console!==name||request.repo!==repo)return [];
        try{renameSync(join(requests,file),taken);}catch(e){if(e.code==='ENOENT')return [];throw e;}
        rmSync(taken);
        return [{id,...request}];
      });
    }
  };
}

// Runs the requests of one console. A request waits up to 10 seconds for its
// action, which can be missing while the console reads GitHub.
export function actionRunner({files,log=()=>{},say=()=>{},now=Date.now,patience=10000}){
  let waiting=[];
  async function run(request,item,part){
    const record=result=>log({event:'duet-action',action:item.action,...(item.number?{on:item.on,number:item.number}:{}),result,...(item.button?{button:true}:{}),repo:part.repo});
    files.reply(request.id,{state:'running'});
    say('Duet · '+item.line.replace(/^Do \w+: /,''));record('started');
    let answer;
    try{await item.run();answer={state:'done',said:masked(item.said?.()||'').slice(0,300)};}
    catch(error){answer={state:'failed',said:masked(error.stderr||error.message).slice(0,300)};}
    files.reply(request.id,answer);record(answer.state);
  }
  return {
    tick(part,offered){
      waiting.push(...files.take(part));
      const left=[],running=[];
      for(const request of waiting){
        const item=offered.find(item=>item.run&&item.line===request.line),age=now()-request.at;
        if(age>60000||item?.button&&!request.confirmed)files.reply(request.id,{state:'refused'});
        else if(item)running.push(run(request,item,part));
        else if(age<patience)left.push(request);
        else files.reply(request.id,{state:'refused'});
      }
      waiting=left;
      return Promise.all(running);
    }
  };
}
