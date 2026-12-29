// Turns the BMAD stories of a project into GitHub issues, for the Stories view and Duet.
// The hidden first line of an issue says which story it is, so that a second run, another
// computer or an interrupted one never creates it again. See docs/bmad.md.
import {createHash} from 'node:crypto';
import {storyIssue} from './bmad-stories.mjs';
import {isType,typeLabel} from './change-types.mjs';
import {textPrivacy} from './git-transport.mjs';
import {createIssue} from './new-issues.mjs';
import {pendingDecision} from './outbox.mjs';
import {clean} from './pr-model.mjs';
import {api} from './release.mjs';
import {readPlan} from './stories.mjs';
import {hasRole} from './trust.mjs';

const MARK=/^<!-- branch-valet:story v1 story=(\d+\.\d+[a-z]?) path=(\S+) commit=([0-9a-f]{7,64}) -->\r?\n/;
const names=item=>(item.labels||[]).map(label=>label.name||label);
const status=item=>names(item).filter(name=>name.startsWith('status:')).map(name=>name.slice(7)).join(', ');
const same=text=>String(text||'').replace(/\r\n?/g,'\n').trim();

// The issues that say they are a story, open and closed: {number, url, open, story, commit,
// title, body, status}. Anyone can copy the line on a public repository, so only issues of
// people with a role in it count. In the order of creation, a new one never moves the pages.
export async function readStoryIssues(repo,ask=api){
  const found=[];
  for(let page=1;;page++){
    const list=await ask('repos/'+repo+'/issues?state=all&sort=created&direction=asc&per_page=100&page='+page);
    for(const item of list){
      const mark=!item.pull_request&&hasRole(item)&&MARK.exec(item.body||'');
      if(mark)found.push({number:item.number,url:item.html_url,open:item.state==='open',story:mark[1],path:mark[2],commit:mark[3],title:item.title,body:item.body,status:status(item)});
    }
    if(list.length<100)return found;
  }
}

// A plan of BMAD 7 starts its numbers again, so there the folder of the plan also counts.
const inPlan=({path},{scope})=>!scope||!path||path.startsWith(scope.split('/').map(encodeURIComponent).join('/')+'/');
// One row for each story, in the order of the plan, with its issue. state is one word:
// detail, ready, waiting, progress, review, done, check, or published when it has an issue
// and is not done. can says that its issue can be created. why says why not, or what to know.
export function storyRows({repo,commit,epics,issues}){
  const rows=[];
  for(const epic of epics)for(const [index,story] of epic.stories.entries()){
    const own=issues.filter(issue=>issue.story===story.number&&inPlan(issue,story)),issue=own.find(item=>item.open)||own.at(-1);
    const before=story.after?rows.find(row=>row.number===story.after):undefined,depends=before?.issue?.number;
    const text=storyIssue(story,{repo,commit,epic:epic.title,depends}),problem=story.problem||text.problem;
    const row={number:story.number,epic:epic.epic,epicTitle:epic.title,first:!index,title:story.title,path:story.path,after:story.after,issue,post:{title:text.title,body:text.body},type:story.change||'',release:story.release||'',
      // What you confirm. The commit changes with every merge, so it does not count.
      mark:createHash('sha256').update(JSON.stringify([story.title,story.body,story.state,story.path,story.change,story.release])).digest('hex').slice(0,16)};
    const word=problem||own.length>1?'check':story.state;
    row.state=issue&&!['done','check'].includes(word)?'published':word;
    if(own.length>1)row.why='It has several issues: '+own.map(item=>'#'+item.number).join(', ')+'. Close the extra ones and delete their first line.';
    else if(problem)row.why=problem;
    else if(issue){
      // The same text again, from the commit and the issue that it names.
      const then=storyIssue(story,{repo,commit:issue.commit,epic:epic.title,depends:/\nDepends on #(\d+)\s*$/.exec(issue.body)?.[1]});
      row.changed=issue.open&&(same(then.body)!==same(issue.body)||then.title!==issue.title);
      row.next=issue.open&&story.state==='ready'&&!issue.status;
    }
    else if(word==='detail')row.why=story.tree?'BMAD still has to detail it in its own file, and you approve it there. Ask bmad-agent-po for it.':'BMAD still has to write its own file, with gds-create-story or bmad-create-story.';
    else if(word==='waiting'&&!before.issue&&!['progress','review'].includes(before.state)){row.why='Story '+story.after+' comes first and has no issue yet.';row.needs=story.after;}
    row.can=!issue&&own.length<2&&!problem&&['ready','waiting'].includes(word);
    rows.push(row);
  }
  return rows;
}
// The labels of its issue. type is the one that you chose, for a story that does not say it.
export const storyLabels=(row,type)=>[...(row.state==='ready'?['status:ready']:[]),...(row.type||type?[typeLabel(row.type||type)]:[]),...(row.release?['release:'+row.release]:[])];
export function rowText(row){
  const {issue}=row;
  if(row.state==='check')return 'Check it';
  if(row.state==='done')return '✓ Done';
  if(issue)return !issue.open?'Issue closed':row.changed?'Issue differs from the story':row.next?'Next: needs status:ready':issue.status?'Issue: '+issue.status:'Issue waits for '+(row.after||'a label');
  return {detail:'Needs detail',ready:'Ready',waiting:'Ready, waits for '+row.after,progress:'In progress',review:'In review'}[row.state];
}
const several=(n,one,many)=>n+' '+(n===1?one:many);

// repo: owner/name. planning: the shared setting. The other options replace GitHub in tests.
export function storyConsole({repo,planning,ask=api,plan=()=>readPlan({repo,planning}),check=textPrivacy({repo}),create=post=>createIssue(repo,post),created=()=>{},changed=()=>{},now=Date.now}){
  const s={rows:null,commit:'',problems:[],error:'',at:0,loading:null,busy:'',plan:null};
  // Private data that waits for you, and what you accepted, by story.
  const held=new Map(),cleared=new Map();
  async function read(){
    const [found,issues]=await Promise.all([plan(),readStoryIssues(repo,ask)]);
    const rows=storyRows({repo,...found,issues});
    Object.assign(s,{rows,commit:found.commit,problems:found.problems,plan:found.plan,error:'',at:now()});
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
    const made=[],stopped=[],later=[];
    try{
      await s.loading;
      let found=await read();
      const wanted=found.rows.filter(row=>numbers.includes(row.number));
      const missing=numbers.find(number=>!wanted.some(row=>row.number===number));
      if(missing)throw Error('Story '+missing+' is not in the default branch any more.');
      // Nothing is created unless all of them can be.
      for(const row of wanted){
        if(row.issue)throw Error('Story '+row.number+' already has issue #'+row.issue.number+'.');
        if(marks[row.number]&&marks[row.number]!==row.mark)throw Error('Story '+row.number+' changed meanwhile. Read it again and repeat.');
        if(!row.can)throw Error('Story '+row.number+' cannot be published: '+(row.why||'it is '+rowText(row).toLowerCase()+'.'));
        if(row.needs&&!numbers.includes(row.needs))throw Error('Story '+row.number+' cannot be published yet. '+row.why);
      }
      const untold=wanted.find(row=>!row.type&&!isType(types[row.number]));
      if(untold)throw Error('Story '+untold.number+' does not say its type of change. Choose one, or add it to the story.');
      for(const {number} of wanted){
        s.busy='Creating issue '+(made.length+stopped.length+later.length+1)+' of '+wanted.length;changed();
        // Read again for each one: the story before it may have its issue now, and somebody
        // else may have created this one.
        if(made.length)found={...found,issues:merge(await readStoryIssues(repo,ask),made)};
        const row=storyRows({repo,...found}).find(item=>item.number===number);
        if(row.issue)throw Error('Story '+number+' already has issue #'+row.issue.number+'.');
        // The story before it was held.
        if(row.needs){later.push(number);continue;}
        const result=await check({cleared:cleared.get(number)||[],texts:[{place:'Issue title',scope:'github:issues',text:row.post.title},{place:'Issue text',scope:'github:issues',text:row.post.body}]});
        if(result.items.length){held.set(number,{mark:row.mark,type:types[number],title:row.title,problems:result.problems,store:pendingDecision(result.items,'claude')});stopped.push(number);continue;}
        const labels=storyLabels(row,types[number]),issue=await create({...row.post,labels});
        cleared.delete(number);held.delete(number);
        made.push({number,issue,row,commit:found.commit,labels});
        s.rows=storyRows({repo,...found,issues:merge(found.issues,made)});
      }
      return {made:made.map(({number,issue})=>({number,issue:issue.number})),held:stopped,later};
    }catch(error){
      throw Object.assign(Error((made.length?'Created '+list(made)+', then stopped: ':'')+clean(error.stderr||error.message).trim()),{made});
    }finally{s.busy='';changed();if(made.length)created();}
  }
  const list=made=>made.map(({number,issue})=>'#'+(issue.number||issue)+' (story '+number+')').join(', ');
  // GitHub can take a moment to list a new issue.
  function merge(issues,made){
    return [...issues,...made.filter(({issue})=>!issues.some(item=>item.number===issue.number)).map(({number,issue,row,commit,labels})=>
      ({number:issue.number,url:issue.url,open:true,story:number,commit,title:row.post.title,body:row.post.body,status:status({labels})}))];
  }
  const said=({made,held:stopped,later=[]})=>[made.length?'Created '+list(made)+'.':'No issues were created.',...(stopped.length?[several(stopped.length,'story','stories')+' held back for private data: '+stopped.join(', ')+'. Press U in the Stories view.']:[]),...(later.length?['Not created, because an earlier story has no issue: '+later.join(', ')+'.']:[])].join(' ');
  return {s,refresh,publish,said,held,accept(number,keys){cleared.set(number,[...new Set([...(cleared.get(number)||[]),...keys])]);held.delete(number);},
    rows:()=>s.rows||[],
    // The ones that can start now: the next story of each epic, if it has no issue.
    next:()=>(s.rows||[]).filter(row=>row.can&&row.state==='ready'&&!held.has(row.number))};
}
