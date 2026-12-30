// Turns the BMAD stories of a project into GitHub issues, for the Stories view and Duet.
// The hidden first line of an issue says which story it is, so that a second run, another
// computer or an interrupted one never creates it again. See docs/bmad.md.
import {createHash} from 'node:crypto';
import {bmadLinks,epicMark,has} from './bmad-links.mjs';
import {bmad as project} from './bmad-repo.mjs';
import {epicIssue,storyIssue} from './bmad-stories.mjs';
import {isType} from './change-types.mjs';
import {textPrivacy} from './git-transport.mjs';
import {createIssue} from './new-issues.mjs';
import {providers} from './agent-adapters.mjs';
import {pendingDecision} from './outbox.mjs';
import {clean} from './pr-model.mjs';
import {api} from './release.mjs';
import {statuses} from './status-labels.mjs';
import {readPlan} from './stories.mjs';
import {storyLabels} from './story-labels.mjs';
import {openPoints,personOpen,personSteps} from './story-person.mjs';
import {MARK} from './story-mark.mjs';
import {hasRole} from './trust.mjs';

const names=item=>(item.labels||[]).map(label=>label.name||label);
const status=(item,by=statuses)=>by.read(names(item)).filter(name=>name.startsWith('status:')).map(name=>name.slice(7)).join(', ');
const same=text=>String(text||'').replace(/\r\n?/g,'\n').trim();

// The issues that say they are a story, open and closed: {number, url, open, story, commit,
// title, body, status}. Anyone can copy the line on a public repository, so only issues of
// people with a role in it count. In the order of creation, a new one never moves the pages.
// by: the labels of the project. numbers: issues that BMAD's files name, published by Sofia.
// The issues of epics are in the list too, with epic instead of story.
export async function readStoryIssues(repo,ask=api,{by=statuses,numbers=[]}={}){
  const found=[],own=by.bmad?Object.values(by.names.status):[];
  for(let page=1;;page++){
    const list=await ask('repos/'+repo+'/issues?state=all&sort=created&direction=asc&per_page=100&page='+page);
    for(const item of list){
      const mark=!item.pull_request&&hasRole(item)&&MARK.exec(item.body||''),epic=by.bmad&&!mark&&epicMark(item);
      const facts={number:item.number,url:item.html_url,open:item.state==='open',dropped:item.state_reason==='not_planned',title:item.title,body:item.body||'',status:status(item,by),
        ...(by.bmad?{placed:own.some(label=>has(item,label))||/status:/.test(names(item).join()),labels:names(item),milestone:Boolean(item.milestone)}:{})};
      if(mark)found.push({...facts,story:mark[1],path:mark[2],commit:mark[3]});
      else if(epic)found.push({...facts,epic:epic[1],path:epic[2]});
      else if(numbers.includes(item.number)&&!item.pull_request&&hasRole(item))found.push({...facts,tracked:true});
    }
    if(list.length<100)return found;
  }
}

// A plan of BMAD 7 starts its numbers again, so there the folder of the plan also counts.
const inPlan=({path},{scope})=>!scope||!path||path.startsWith(scope.split('/').map(encodeURIComponent).join('/')+'/');
// The issue of an epic, and whether something that comes first still has none. Without it the
// story could start too early. Stories that are built on the default branch do not count.
const epicFor=(issues,{epic,path})=>issues.find(issue=>issue.epic===epic&&decodeURIComponent(issue.path)===path);
function unborn(name,{rows,epics,issues}){
  const epic=epics.find(item=>'epic '+item.epic===name),built=['review','done'];
  if(epic)return !epicFor(issues,epic)&&!epic.closed&&epic.stories.some(story=>story.state!=='done');
  const row=rows.find(item=>item.number===name);
  return !row?.issue&&!built.includes(row?.state);
}
const said=name=>(/^epic /.test(name)?'Epic '+name.slice(5):'Story '+name)+' comes first and has no issue yet.';
// One row for each story, in the order of the plan, with its issue. state is one word:
// detail, decide, ready, waiting, progress, review, done, check, or published when it has an issue
// and is not done. can says that its issue can be created. why says why not, or what to know.
// by: the labels of the project. store: where BMAD 7 keeps its tickets. Sofia creates the
// issues when that is GitHub, because two publishers would make each ticket twice.
export function storyRows({repo,commit,epics,issues,by=statuses,store=project?.store||'repo'}){
  const rows=[];
  for(const epic of epics)for(const [index,story] of epic.stories.entries()){
    const theirs=by.bmad&&store!=='repo',tracked=theirs&&Number(story.tracker);
    const own=theirs?issues.filter(issue=>tracked&&issue.number===tracked):issues.filter(issue=>issue.story===story.number&&inPlan(issue,story)),issue=own.find(item=>item.open)||own.at(-1);
    // Without issues for epics, the ones of all its stories come first.
    const blockers=(story.blockers||[]).flatMap(name=>by.bmad&&!by.names.types.epic&&/^epic /.test(name)?epics.find(item=>'epic '+item.epic===name).stories.map(item=>item.number):[name]);
    const before=story.after?rows.find(row=>row.number===story.after):undefined,depends=before?.issue?.number;
    const text=storyIssue(story,{repo,commit,epic:epic.title,depends}),problem=story.problem||text.problem||(story.hitl&&!by.bmad&&['ready','waiting'].includes(story.state)?'BMAD marked it for a person, so it does not go to an agent.':'');
    const row={number:story.number,epic:epic.epic,epicTitle:epic.title,first:!index,title:story.title,path:story.path,after:story.after,issue,post:{title:text.title,body:text.body},type:story.change||'',release:story.release||'',kind:story.kind,risk:story.risk,hitl:Boolean(story.hitl),blockers,
      // What you confirm. The commit changes with every merge, so it does not count.
      mark:createHash('sha256').update(JSON.stringify([story.title,story.body,story.state,story.path,story.change,story.release,...(by.bmad?[story.hitl,story.risk,story.kind,story.blockers,story.planCheck,story.doneCheck]:[])])).digest('hex').slice(0,16)};
    // Built, merged and closed is done here. BMAD's files say it once the epic is closed.
    const word=problem||own.length>1?'check':by.bmad&&issue&&!issue.open&&!issue.dropped&&story.state==='review'?'done':story.state;
    row.waits=Boolean(by.bmad&&story.state==='waiting');
    row.unfinished=Boolean(by.bmad&&!theirs&&issue?.open&&!issue.placed);
    row.state=issue&&!row.unfinished&&!['done','check'].includes(word)?'published':word;
    if(own.length>1)row.why='It has several issues: '+own.map(item=>'#'+item.number).join(', ')+'. Close the extra ones and delete their first line.';
    else if(problem)row.why=problem;
    else if(issue&&theirs){}
    else if(issue){
      // The same text again, from the commit and the issue that it names.
      const then=storyIssue(story,{repo,commit:issue.commit,epic:epic.title,depends:/\nDepends on #(\d+)\s*$/.exec(issue.body)?.[1]});
      row.changed=issue.open&&(same(then.body)!==same(issue.body)||then.title!==issue.title);
      row.next=!by.bmad&&issue.open&&story.state==='ready'&&!issue.status;
    }
    else if(word==='detail')row.why=story.tree?'BMAD still has to detail it in its own file, and you approve it there. Ask bmad-agent-po for it.':'BMAD still has to write its own file, with gds-create-story or bmad-create-story.';
    else if(theirs&&['ready','waiting'].includes(word))row.why=store==='github'?'Sofia (bmad-agent-po) creates the issues of this project. Ask Sofia to publish it, and merge the file with its number.':'BMAD keeps the tickets of this project in '+store+', so they have no issue on GitHub.';
    else if(by.bmad&&word==='waiting'){
      const first=blockers.find(name=>unborn(name,{rows,epics,issues}));
      if(first){row.why=said(first);row.needs=/^epic /.test(first)?rows.find(other=>'epic '+other.epic===first&&other.can)?.number||story.after:first;}
    }
    else if(word==='waiting'&&!before.issue&&!['progress','review'].includes(before.state)){row.why='Story '+story.after+' comes first and has no issue yet.';row.needs=story.after;}
    if(row.unfinished&&!problem&&own.length<2)row.why='Its issue is not finished: its epic, its order or its labels are missing. p completes it.';
    // What only you can decide or do comes before the issue. Afterwards nobody asks.
    const asked=Boolean(story.question)&&problem===story.problem,steps=by.bmad&&(asked||['ready','waiting'].includes(story.state))&&personSteps(story),open=steps&&!issue&&!theirs&&(!problem||asked)?personOpen(steps,story.hitl):'';
    if(steps){row.later=steps.after;row.asks=steps.asks;}
    // due: nothing else holds its issue back, so its turn has come.
    if(open){row.state='decide';row.points=openPoints(steps,story.hitl);row.due=!blockers.some(name=>unborn(name,{rows,epics,issues}));row.open=row.why=open;delete row.needs;}
    row.can=!open&&!theirs&&own.length<2&&!problem&&['ready','waiting'].includes(story.state)&&(!issue||row.unfinished);
    rows.push(row);
  }
  return rows;
}
export {storyLabels};
export function rowText(row){
  const {issue}=row;
  if(row.state==='check')return 'Check it';
  if(row.state==='done')return '✓ Done';
  if(issue)return !issue.open?issue.dropped?'Issue dropped':'Issue closed':row.unfinished?'Issue not finished':row.changed?'Issue differs from the story':row.next?'Next: needs status:ready':issue.status?'Issue: '+(issue.status==='ready'&&row.hitl?'ready, for a person':issue.status==='ready'&&row.waits?'waits for '+row.after:statuses.shown('status:'+issue.status).replace(/^status:/,'')):row.hitl?'Issue for a person':'Issue waits for '+(row.after||'a label');
  return {detail:'Needs detail',decide:'Decide first',ready:'Ready',waiting:'Ready, waits for '+row.after,progress:'In progress',review:'In review'}[row.state];
}
const several=(n,one,many)=>n+' '+(n===1?one:many);

// repo: owner/name. planning: the shared setting. The other options replace GitHub in tests.
export function storyConsole({repo,planning,ask=api,plan=()=>readPlan({repo,planning}),check=textPrivacy({repo}),create=post=>createIssue(repo,post),by=statuses,store=project?.store||'repo',created=()=>{},changed=()=>{},now=Date.now}){
  const s={rows:null,commit:'',problems:[],error:'',at:0,loading:null,busy:'',plan:null};
  // Private data that waits for you, and what you accepted, by story.
  const held=new Map(),cleared=new Map();
  const links=by.bmad?bmadLinks({repo,names:by.names,ask,create}):null;
  const readIssues=found=>readStoryIssues(repo,ask,{by,numbers:by.bmad&&store!=='repo'?found.epics.flatMap(epic=>epic.stories).map(story=>Number(story.tracker)).filter(Boolean):[]});
  const rowsOf=found=>storyRows({repo,...found,by,store});
  async function read(){
    const [found,early]=by.bmad&&store!=='repo'?[await plan()]:await Promise.all([plan(),readStoryIssues(repo,ask,{by})]),issues=early||await readIssues(found);
    s.epics=issues.filter(issue=>issue.epic);
    const rows=rowsOf({...found,issues});
    Object.assign(s,{rows,tree:found.epics,title:found.kind==='initiative'?found.title:'',commit:found.commit,problems:found.problems,plan:found.plan,error:'',at:now()});
    for(const [number,item] of held)if(rows.find(row=>row.number===number)?.mark!==item.mark)held.delete(number);
    return {...found,issues,rows};
  }
  // age: how old the last reading can be, in milliseconds.
  function refresh(age=0){
    if(s.loading)return s.loading;
    if(s.busy||s.at&&now()-s.at<age)return Promise.resolve();
    s.loading=read().catch(error=>{s.error=clean(error.stderr||error.message).replace(/\s+/g,' ').trim().slice(0,200);}).then(()=>{s.loading=null;changed();});
    changed();
    return s.loading;
  }
  // Creates the issues of these stories, in the order of the plan. marks: {number: mark} of
  // what you confirmed. types: {number: type} for the stories that do not say theirs. Returns {made: [{number, issue}], held,
  // later}: the ones with private data, and the ones that come after those.
  async function publish(numbers,marks={},types={}){
    if(s.busy)throw Error('Issues are already being created.');
    s.busy='Reading the stories';changed();
    const made=[],stopped=[],later=[],epics=[];
    const rowsNow=found=>rowsOf({...found,issues:merge(found.issues,made)});
    try{
      await s.loading;
      let found=await read();
      const wanted=found.rows.filter(row=>numbers.includes(row.number));
      const missing=numbers.find(number=>!wanted.some(row=>row.number===number));
      if(missing)throw Error('Story '+missing+' is not in the default branch any more.');
      // Nothing is created unless all of them can be.
      for(const row of wanted){
        if(row.issue&&!row.unfinished)throw Error('Story '+row.number+' already has issue #'+row.issue.number+'.');
        if(marks[row.number]&&marks[row.number]!==row.mark)throw Error('Story '+row.number+' changed meanwhile. Read it again and repeat.');
        if(!row.can)throw Error('Story '+row.number+' cannot be published: '+(row.why||'it is '+rowText(row).toLowerCase()+'.'));
        if(row.needs&&!row.issue&&!numbers.includes(row.needs))throw Error('Story '+row.number+' cannot be published yet. '+row.why);
      }
      const untold=wanted.find(row=>!row.type&&!isType(types[row.number]));
      if(untold)throw Error('Story '+untold.number+' does not say its type of change. Choose one, or add it to the story.');
      for(const {number} of wanted){
        s.busy='Creating issue '+(made.length+stopped.length+later.length+1)+' of '+wanted.length;changed();
        // Read again for each one: the story before it may have its issue now, and somebody
        // else may have created this one.
        if(made.length)found={...found,issues:merge(await readIssues(found),made)};
        const row=rowsOf(found).find(item=>item.number===number),epic=links&&found.epics.find(item=>item.epic===row.epic);
        if(row.issue&&!row.unfinished)throw Error('Story '+number+' already has issue #'+row.issue.number+'.');
        // The story before it was held.
        if(row.needs){later.push(number);continue;}
        const parent=epic&&{post:epicIssue(epic,{repo,commit:found.commit}),known:epicFor([...epics,...found.issues],epic)},stone=links&&found.kind==='initiative'?found.title:'';
        const more=[...(parent&&!parent.known&&by.names.types.epic?[['Epic title',parent.post.title],['Epic text',parent.post.body]]:[]),...(stone&&by.names.milestones?[['Milestone title',stone]]:[])].map(([place,text])=>({place,scope:'github:issues',text}));
        const result=await check({cleared:cleared.get(number)||[],texts:[...more,{place:'Issue title',scope:'github:issues',text:row.post.title},{place:'Issue text',scope:'github:issues',text:row.post.body}]});
        if(result.items.length){held.set(number,{mark:row.mark,type:types[number],title:row.title,problems:result.problems,store:pendingDecision(result.items,providers[0])});stopped.push(number);continue;}
        const all={...found,rows:rowsNow(found),issues:[...epics,...found.issues]},gone=links&&row.blockers.find(name=>unborn(name,all));
        if(gone)throw Error(said(gone));
        const before=links?row.blockers.map(name=>(/^epic /.test(name)?epicFor(all.issues,all.epics.find(item=>'epic '+item.epic===name)):all.rows.find(item=>item.number===name)?.issue)?.number).filter(Boolean):[];
        const labels=storyLabels(row,types[number],by.names);
        // The status waits until the issue has its place, see bmad-links.mjs.
        const last=links?[by.names.status.backlog,'status:ready'].filter(name=>labels.includes(name)):[],issue=row.issue||await create({...row.post,labels:labels.filter(name=>!last.includes(name))});
        cleared.delete(number);held.delete(number);
        made.push({number,issue,row,commit:found.commit,labels:links?[]:labels});
        if(links){
          const number=await links.milestone(stone),own=await links.epic(parent.post,parent.known,number);
          if(own&&!parent.known)epics.push({epic:epic.epic,path:encodeURIComponent(epic.path),number:own,open:true,labels:[by.names.status.backlog],milestone:true});
          await links.finish({number:issue.number,parent:own,blockers:before,stone:number,labels:row.issue?labels:last});
          made.at(-1).labels=labels;made.at(-1).placed=true;
        }
        s.rows=rowsNow(found);s.epics=[...epics,...found.issues.filter(issue=>issue.epic)];
      }
      return {made:made.map(({number,issue})=>({number,issue:issue.number})),held:stopped,later};
    }catch(error){
      throw Object.assign(Error((made.length?'Created '+list(made)+', then stopped: ':'')+clean(error.stderr||error.message).trim()),{made});
    }finally{s.busy='';changed();if(made.length)created();}
  }
  const list=made=>made.map(({number,issue})=>'#'+(issue.number||issue)+' (story '+number+')').join(', ');
  // GitHub can take a moment to list a new issue.
  function merge(issues,made){
    const placed=made.filter(item=>item.placed).map(({issue})=>issue.number);
    return [...issues.map(item=>placed.includes(item.number)?{...item,placed:true}:item),...made.filter(({issue})=>!issues.some(item=>item.number===issue.number)).map(({number,issue,row,commit,labels,placed})=>
      ({number:issue.number,url:issue.url,open:true,story:number,commit,title:row.post.title,body:row.post.body,status:status({labels},by),placed}))];
  }
  const summary=({made,held:stopped,later=[]})=>[made.length?'Created '+list(made)+'.':'No issues were created.',...(stopped.length?[several(stopped.length,'story','stories')+' held back for private data: '+stopped.join(', ')+'. Press U in the Stories view.']:[]),...(later.length?['Not created, because an earlier story has no issue: '+later.join(', ')+'.']:[])].join(' ');
  return {s,refresh,publish,said:summary,held,accept(number,keys){cleared.set(number,[...new Set([...(cleared.get(number)||[]),...keys])]);held.delete(number);},
    rows:()=>s.rows||[],
    // What else publishing these stories creates on GitHub, as lines to read before you confirm.
    also(rows){
      if(!links||!rows.length)return [];
      const epics=by.names.types.epic?(s.tree||[]).filter(epic=>rows.some(row=>row.epic===epic.epic)&&!epicFor(s.epics||[],epic)):[];
      return [...epics.map(epic=>'The issue of epic '+epic.epic+': '+clean(epic.title).replace(/\s+/g,' ')+'. No agent works on it.'),...(s.title&&by.names.milestones?['The milestone '+clean(s.title).replace(/\s+/g,' ')+', if it is not there yet.']:[])];
    },
    // An agent started on this issue, so its epic is in progress too.
    async started(number){const row=(s.rows||[]).find(item=>item.issue?.number===number);if(links&&row&&store==='repo'){const epic=(s.epics||[]).find(item=>item.epic===row.epic&&item.open);await links.started(epic);if(epic)epic.labels=epic.labels.filter(label=>label!==by.names.status.backlog);}},
    // The ones that can start now: the next story of each epic, if it has no issue.
    next:()=>(s.rows||[]).filter(row=>row.can&&row.state==='ready'&&!row.hitl&&!held.has(row.number))};
}
