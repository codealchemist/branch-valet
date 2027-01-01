import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stripVTControlCharacters as plain} from 'node:util';
import {editable,issueBody,markTodo,parseDraft,parseEdited,parseItems,parseTodo} from '../src/issue-drafts.mjs';
import {analysisArgs,draftAgent} from '../src/draft-agent.mjs';
import {codexTurn} from '../tools/agent-sandbox/agents/adapters/codex/commands.mjs';
import {draftSources,findFiles,inspect} from '../src/draft-sources.mjs';
import {fakeCheck} from './fake-check.mjs';
import {createNewIssuesView} from '../src/new-issues-view.mjs';

const source=`# Project

- Add sound
  when a door opens
  - keep it short
  - [x] pick a format
- [x] Finished already
- Fix the lamp (#12)

A paragraph that is not an item.

## Later
1. Dark mode

   With a second paragraph.
* Example
  \`\`\`
  - not an item
  \`\`\`
`;
const draft=(fields={})=>({verdict:'create',note:'Clear.',title:'Add door sound',body:'Play a sound.',acceptance:['Sound plays'],questions:[],duplicateOf:null,parts:[],...fields});
const settle=()=>new Promise(resolve=>setTimeout(resolve,5));
function folder(t,text=source){
  const dir=mkdtempSync(join(tmpdir(),'todo-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'todo.md'),text);
  return {dir,file:join(dir,'todo.md')};
}

test('top-level bullets become items with their nested lines, state and section',()=>{
  const items=parseTodo(source);
  assert.deepEqual(items.map(i=>[i.section,i.text.split('\n')[0],i.done,i.issues]),[
    ['Project','Add sound',false,[]],['Project','Finished already',true,[]],['Project','Fix the lamp (#12)',false,[12]],
    ['Later','Dark mode',false,[]],['Later','Example',false,[]]]);
  assert.equal(items[0].text,'Add sound\nwhen a door opens\n- keep it short\n- [x] pick a format');
  assert.match(items[3].text,/With a second paragraph/);
  assert.match(items[4].text,/- not an item/);
  assert.equal(new Set(parseTodo('- same\n- same').map(i=>i.id)).size,2);
  assert.deepEqual(parseTodo('No bullets here.'),[]);
});

test('marking adds the number after the opening paragraph and changes nothing else',t=>{
  const {file}=folder(t,source.replaceAll('\n','\r\n'));
  const [first]=parseTodo(readFileSync(file,'utf8'));
  // An unrelated edit made while the issue was being created is kept.
  writeFileSync(file,readFileSync(file,'utf8')+'- New idea\r\n');
  assert.equal(markTodo(file,first.id,[3,4]),true);
  assert.equal(readFileSync(file,'utf8'),(source+'- New idea\n').replace('when a door opens','when a door opens (#3, #4)').replaceAll('\n','\r\n'));
  assert.deepEqual(parseTodo(readFileSync(file,'utf8'))[0].issues,[3,4]);
  assert.equal(markTodo(file,first.id,[5]),false);
});

test('agent drafts are validated, bounded and stripped of control characters',()=>{
  const parsed=parseDraft('Sure:\n'+JSON.stringify({...draft(),title:'A\x1b[31m title',questions:['q',3],duplicateOf:'7',extra:1}));
  assert.equal(parsed.title,'A [31m title');
  assert.deepEqual([parsed.questions,parsed.duplicateOf,parsed.extra],[['q'],null,undefined]);
  assert.equal(parseDraft(JSON.stringify(draft({verdict:'split',parts:['one']}))).verdict,'create');
  assert.throws(()=>parseDraft('no'),/readable draft/);
  assert.throws(()=>parseDraft('{"verdict":"create","title":""}'),/incomplete/);
});

test('an edited draft keeps the text exactly as it will be posted',()=>{
  const text=editable(draft());
  assert.equal(text,'# Add door sound\n\nPlay a sound.\n\n## Acceptance criteria\n\n- [ ] Sound plays\n');
  assert.equal(issueBody(parseEdited(text,draft())),issueBody(draft()));
  assert.throws(()=>parseEdited('no title',draft()),/first line/);
});

test('agents get a read-only toolset, no token and the prompt on stdin',async()=>{
  for(const provider of ['claude','codex'])assert.doesNotMatch(analysisArgs(provider,'/workspace/x',{id:'i',resume:true}).join(' '),/TOKEN|skip-permissions|Write|Bash|workspace-write/);
  const calls=[];
  const agent=draftAgent('o/r',{state:async()=>({agent:'running',proxy:'running',auth:true}),checkout:async(...args)=>calls.push(args),
    schedule:async(kind,options,run)=>run({id:'job'}),run:async(args,input)=>{calls.push([args,input]);return JSON.stringify(draft());}});
  const session=agent.session('claude',2);
  await session.prepare();
  assert.equal((await session.analyze({item:{text:'secret todo'},others:[],issues:[]})).title,'Add door sound');
  assert.match(calls[0][1],/-todo\/analysis-2$/);
  assert.match(calls[1][1],/secret todo/);assert.doesNotMatch(calls[1][0].join(' '),/secret todo/);
});

test('a discussion returns the draft it left and always removes its folder',async()=>{
  const calls=[];
  const agent=draftAgent('o/r',{state:async()=>({agent:'running',proxy:'running',auth:true}),checkout:async()=>{},schedule:async(kind,options,run)=>run({id:'job'}),
    launch:async(file,args)=>{calls.push(['launch',...args]);},run:async(args)=>{calls.push(args);return args.includes('node')?JSON.stringify(draft({title:'Better'})):'';}});
  assert.equal((await agent.discuss('claude',{text:'x'},draft())).title,'Better');
  assert.equal(calls.at(-1)[2],'rm');
});

test('a discussion that ends with an error keeps a changed draft and reports an unchanged one',async()=>{
  const run=change=>{
    let file='';
    return draftAgent('o/r',{state:async()=>({agent:'running',proxy:'running',auth:true}),checkout:async()=>{},schedule:async(kind,options,go)=>go({id:'job'}),
      launch:async()=>{if(change)file=JSON.stringify(draft({title:'Agreed'}));throw Error('Interactive command exited with 130');},
      run:async(args,input)=>{if(args.includes('write'))file=input;return args.includes('node')?file:'';}}).discuss('claude',{text:'x'},draft());
  };
  assert.equal((await run(true)).title,'Agreed');
  await assert.rejects(run(false),/exited with 130/);
});

function fixture(t,{text='- Add sound\n- Dark mode\n',results={},existing=[],fail,found=[],check=fakeCheck(),start=sources=>file=>sources.addList(file)}={}){
  const {dir,file}=folder(t,text),created=[],calls=[],sources=draftSources('o/r',join(dir,'.state'));
  start(sources)(file);
  const deps={repo:'o/r',sources,files:query=>findFiles(dir,query),inspect,created:()=>calls.push('created'),
    agent:{session:(provider,slot)=>({prepare:async()=>{calls.push('prepare');},close:async()=>{},analyze:async({item})=>{
      calls.push(item.text);const result=results[item.text]||draft({title:'Issue: '+item.text});
      if(result instanceof Error)throw result;return result;}}),
      extract:async(provider,{name})=>{calls.push('extract '+name);return found;},
      discuss:async(provider,item,before)=>({...before,title:'Discussed',questions:[]})},
    issues:async()=>existing,check,create:async issue=>{if(fail===issue.title)throw Error('HTTP 502');created.push(issue);return {number:100+created.length,url:'u'};},
    editText:async value=>value.replace(/^# .*/,'# Edited title'),open(){}};
  const app=createNewIssuesView(deps);
  return {app,dir,file,created,calls,deps,sources,screen:(w=110,h=40)=>plain(app.render(w,h)),press:async(...keys)=>{let last;for(const key of keys){last=app.key(key);await settle();}return last;}};
}
const nothing=()=>()=>{};

test('the drafting agent is remembered across restarts when still available',t=>{
  const {deps,dir}=fixture(t);
  const view=providers=>createNewIssuesView({...deps,providers,sources:draftSources('o/r',join(dir,'.state'))});
  const first=view(['claude','codex']);
  first.key('p');
  first.key('2');
  function ideaScreen(providers){
    const app=view(providers);
    app.key('n');
    return plain(app.render(110,40));
  }
  assert.match(ideaScreen(['claude','codex']),/Draft with Codex/i);
  assert.match(ideaScreen(['claude']),/Draft with Claude/i);
});

test('Ollama picker remembers the model, uses it for drafts and can restore the default',async t=>{
  const {deps,dir}=fixture(t);
  const sessions=[];
  const session=deps.agent.session;
  const view=()=>createNewIssuesView({...deps,providers:['ollama'],sources:draftSources('o/r',join(dir,'.state')),
    listLocalModels:async()=>['first:3b','second:7b'],defaultModel:()=>'first:3b',
    agent:{...deps.agent,session:(...args)=>{sessions.push(args[3]);return session(...args);}}});
  const first=view();
  await first.key('m');
  assert.match(plain(first.render(110,40)),/second:7b/);
  first.key('2');
  const next=view();
  await next.key('m');
  assert.match(plain(next.render(110,40)),/second:7b · selected/);
  next.key('\x1b');
  next.key('r');
  await settle();
  assert.deepEqual(sessions,['second:7b']);
  const args=analysisArgs('ollama','/tmp',{id:'draft',model:sessions[0]});
  assert.equal(args[args.indexOf('--model')+1],'second:7b');
  await next.key('m');
  next.key('0');
  assert.equal(draftSources('o/r',join(dir,'.state')).modelFor('ollama'),undefined);
});

test('analyze, accept and confirm create the issues and mark the file',async t=>{
  const {app,file,created,calls,press,screen}=fixture(t);
  await press('a');assert.match(screen(),/before accepting/);
  await press('A');
  assert.deepEqual(calls,['prepare','Add sound','Dark mode']);
  assert.match(screen(),/> ○ decide +ready +Issue: Add sound/);
  await press('a','a');
  assert.match(screen(),/Every item is decided/);
  await press('s','\r');
  assert.equal(created.length,0,'Enter does not confirm');
  assert.match(screen(),/These issues will be created in o\/r[\s\S]*checked for private data first[\s\S]*Claude Duet or on GitHub are not/);
  await press('y');
  assert.deepEqual(created.map(i=>[i.title,i.labels]),[['Issue: Add sound',[]],['Issue: Dark mode',[]]]);
  assert.match(created[0].body,/## Acceptance criteria\n\n- \[ \] Sound plays/);
  assert.equal(readFileSync(file,'utf8'),'- Add sound (#101)\n- Dark mode (#102)\n');
  assert.equal(app.rows().length,0);
  assert.equal(calls.at(-1),'created','the issue list is refreshed');
  assert.match(screen(),/2 in the file already have issues[\s\S]*No new issues yet[\s\S]*Created #101, #102\./);
});

test('an issue with private data waits until each value is decided, the others are created',async t=>{
  const key='AKIA'+'X'.repeat(16),mail='ana@corp.example.org',check=fakeCheck({[key]:'credential',[mail]:'email'});
  const {app,deps,file,created,press,screen}=fixture(t,{check,results:{'Add sound':draft({title:'Issue: Add sound',body:'Use '+key+' and ask '+mail})}});
  await press('A','a','a','s','y');
  assert.deepEqual(created.map(i=>i.title),['Issue: Dark mode']);
  assert.match(screen(),/> ! privacy \[U\][\s\S]*The issue was not created[\s\S]*Issue text:1[\s\S]*1 item held back: private data to decide\. Press U/);
  assert.equal(app.summary(),'1 privacy');
  assert.doesNotMatch(JSON.stringify(deps.sources.read()),/"items"/,'findings are not saved');
  await press('U');
  assert.match(screen(),/Privacy review · New issue · 2 findings/);
  await press('A','s');
  assert.match(screen(),/1 finding still to decide/,'a credential is never accepted in bulk');
  await press('x','s');
  assert.match(screen(),/Remove 1 from the draft/);
  await press('\r');assert.equal(created.length,1,'Enter goes back');
  await press('s','y');
  const [row]=app.rows();
  assert.equal(row.entry.decision,undefined);
  assert.match(row.entry.draft.body,/Use \[removed\] and ask ana@corp/);
  assert.equal(created.length,1,'the changed draft needs a new decision');
  await press('a','s','y');
  assert.match(created[1].body,/\[removed\] and ask ana@corp/);
  assert.equal(readFileSync(file,'utf8'),'- Add sound (#102)\n- Dark mode (#101)\n');
  assert.deepEqual(check.calls.at(-1).cleared,[mail.length+'email']);
});

test('accepting every value creates the issue, and a failed check creates nothing',async t=>{
  const mail='ana@corp.example.org',{created,press,deps,screen}=fixture(t,{text:'- Add sound\n',check:fakeCheck({[mail]:'email'}),results:{'Add sound':draft({title:'Ask '+mail})}});
  await press('A','a','s','y','U','a','s');
  assert.match(screen(),/Create the issue on GitHub/);
  await press('y');
  assert.deepEqual(created.map(i=>i.title),['Ask '+mail]);
  const broken=fixture(t,{check:async()=>{throw Error('Privacy scanner unavailable.');}});
  await broken.press('A','a','a','s','y');
  assert.equal(broken.created.length,0);
  assert.match(broken.screen(),/Creating issues failed · Privacy scanner unavailable/);
});

test('labels are only added when chosen, and skipped items create nothing',async t=>{
  const {created,press,file}=fixture(t);
  await press('A','l','2','a','x','s','y');
  assert.deepEqual(created.map(i=>i.labels),[['agent:claude','status:ready']]);
  assert.equal(readFileSync(file,'utf8'),'- Add sound (#101)\n- Dark mode\n');
});

test('the type of the draft becomes a label, and T changes it without losing the accept',async t=>{
  assert.equal(parseDraft(JSON.stringify(draft({type:'docs'}))).type,'docs');
  assert.ok(!('type' in parseDraft(JSON.stringify(draft({type:'other'})))));
  const {created,press,screen}=fixture(t,{results:{'Add sound':draft({title:'Sound',type:'feature'}),'Dark mode':draft({title:'Dark'})}});
  await press('A');assert.match(screen(),/Issue preview · type:feature/);assert.match(screen(160),/\[T\] Type: Feature/);
  await press('a');assert.match(screen(),/no type yet, press T/);
  await press('a','s');assert.match(screen(),/No type of change\. The changelog needs one/);
  await press('\x1b');await press('T');assert.match(screen(),/\[1\] Feature[\s\S]*\[5\] Chore/);
  const other=screen();await press('4','s','y');
  assert.deepEqual(created.map(i=>i.labels).sort(),[['type:docs'],['type:feature']].sort(),other);
});

test('editing or discussing an accepted draft asks for a new decision',async t=>{
  const {app,press,screen}=fixture(t);
  await press('r','a','\x1b[A','e');
  assert.deepEqual([app.rows()[0].entry.draft.title,app.rows()[0].entry.decision],['Edited title',undefined]);
  await press('r');
  assert.match(screen(),/replaces your edited draft/);
  await press('D','1');
  assert.equal(app.rows()[0].entry.draft.title,'Discussed');
  assert.match(screen(),/Draft updated from the discussion/);
});

test('a split item is marked once every part is created or skipped',async t=>{
  const {app,file,press,screen}=fixture(t,{text:'- Big one\n',results:{'Big one':draft({verdict:'split',parts:['First','Second','Third']})}});
  await press('r','S');
  assert.deepEqual(app.rows().map(row=>row.text),['First','Second','Third']);
  await press('A','a','a','s','y');
  assert.equal(readFileSync(file,'utf8'),'- Big one\n');
  assert.match(screen(),/✓ #101[\s\S]*✓ #102[\s\S]*○ decide/);
  await press('\x1b[B','\x1b[B','x');
  assert.equal(readFileSync(file,'utf8'),'- Big one (#101, #102)\n');
});

test('an open issue with the same title is never created twice',async t=>{
  const {created,press,screen}=fixture(t,{existing:[{number:9,title:'issue: add sound',state:'OPEN'},{number:8,title:'Issue: Dark mode',state:'CLOSED'}]});
  await press('A','a','a','s','y');
  assert.deepEqual(created.map(i=>i.title),['Issue: Dark mode']);
  assert.match(screen(),/Open issue #9 already has this title/);
});

test('a failed creation keeps what was created and can be continued later',async t=>{
  const {deps,dir,file,created,press,screen}=fixture(t,{fail:'Issue: Dark mode'});
  await press('A','a','a','s','y');
  assert.match(screen(),/Created #101, then stopped at "Issue: Dark mode": HTTP 502/);
  assert.equal(readFileSync(file,'utf8'),'- Add sound (#101)\n- Dark mode\n');
  const [row]=createNewIssuesView({...deps,sources:draftSources('o/r',join(dir,'.state'))}).rows();
  assert.deepEqual([row.entry.decision,row.entry.draft.title,created.length],['accepted','Issue: Dark mode',1]);
});

test('one failed analysis does not stop the others, but a failed setup does',async t=>{
  const one=fixture(t,{results:{'Add sound':Object.assign(Error('Provider returned nonsense'),{cause:{stdout:'original output',stderr:'password=private-value'}})}});
  await one.press('A');
  assert.match(one.screen(),/! problem[\s\S]*Provider returned nonsense/);
  const failure=one.app.rows()[0].entry.error;
  assert.match(failure,/stdout\noriginal output/);
  assert.match(failure,/stderr\npassword=\[redacted\]/);
  assert.doesNotMatch(failure,/private-value/);
  assert.equal(one.app.rows()[1].entry.draft.title,'Issue: Dark mode');
  const two=fixture(t);
  two.deps.agent.session=()=>({prepare:async()=>{throw Error('Sign in to claude first');},close:async()=>{}});
  await two.press('A');
  assert.deepEqual(two.calls,[]);
  assert.match(two.screen(),/Sign in to claude first/);
});

test('every action stays visible and frames fit the terminal',async t=>{
  const {app,press}=fixture(t,{results:{'Add sound':draft({questions:['Which '+'words stay whole '.repeat(30)+'?'],body:'long '.repeat(900)})}});
  await press('A');
  for(const [w,h] of [[60,24],[100,30],[160,50]]){
    const lines=plain(app.render(w,h)).split('\n');
    assert.equal(lines.length,h);
    assert.ok(lines.every(line=>line.length<=w));
    assert.doesNotMatch(lines.join('\n'),/\b(?:wor|who|sta) *\n/);
    for(const label of ['Accept','Skip','Edit','Discuss','Labels','Analyze again','Write one','Import from a file','Remove todo.md','Issue list'])assert.ok(lines.join('\n').includes(label),label+' at '+w);
  }
});

test('a typed idea is drafted, or only added, and disappears once its issue exists',async t=>{
  const {app,created,calls,press,screen}=fixture(t,{start:nothing});
  assert.match(screen(),/No new issues yet/);
  await press('n','\r');assert.match(screen(),/Type the idea first/);
  await press('Add q sound','s','\x7f','\x1b','n');
  assert.match(screen(),/Add q sound▌/,'the text survives Esc');
  await press('\r');
  assert.deepEqual(calls,['prepare','Add q sound']);
  assert.match(screen(),/○ decide +ready +Issue: Add q sound[\s\S]*Your idea/);
  await press('n','Line one\rline two','\t');
  assert.deepEqual([app.rows()[1].text,calls.length],['Line one\nline two',2]);
  await press('\x1b[A','a','s','y');
  assert.deepEqual([created.length,app.rows().length],[1,1]);
  await press('X');assert.match(screen(),/Press X again/);
  await press('X');assert.equal(app.rows().length,0);
});

test('a bullet list is offered as such and an agent can read it instead',async t=>{
  const {app,press,screen,file}=fixture(t,{start:nothing});
  await press('i');assert.match(screen(),/> todo\.md/);
  await press('\r');assert.match(screen(),/todo\.md has 2 open bullets[\s\S]*Suggested: 1[\s\S]*‹ \[1\]/);
  await press('\r');
  assert.deepEqual(app.rows().map(row=>row.text),['Add sound','Dark mode']);
  writeFileSync(file,'- Add sound\n- New one\n');
  app.opened();
  assert.deepEqual(app.rows().map(row=>row.text),['Add sound','New one'],'the list follows the file');
  await press('i','\r');assert.match(screen(),/already in the list/);
  await press('X','X','i','\r','2');
  assert.match(screen(),/found no work in todo\.md/);
  rmSync(file);
});

test('issues found in notes keep the file unchanged and can be skipped before drafting',async t=>{
  const notes='Meeting notes\n\nWe want sound.\n- a side remark\n';
  const {app,dir,created,calls,press,screen}=fixture(t,{start:nothing,found:[{text:'Add sound',section:'Audio'},{text:'Buy cake',section:''},{text:'Dark mode',section:''}]});
  writeFileSync(join(dir,'notes.txt'),notes);
  await press('i','note','\r');assert.match(screen(),/Suggested: 2/);
  await press('\r');
  assert.match(screen(),/Found 3 possible issues in notes\.txt/);
  assert.match(screen(),/From notes\.txt · Audio/);
  await press('\x1b[B','x','A');
  assert.deepEqual(calls,['extract notes.txt','prepare','Add sound','Dark mode']);
  await press('\x1b[A','\x1b[A','a','a','s','y');
  assert.equal(created.length,2);
  assert.equal(readFileSync(join(dir,'notes.txt'),'utf8'),notes);
  assert.deepEqual(app.rows().map(row=>row.text),['Buy cake']);
});

test('closing the view leaves the analysis running, and it can be stopped',async t=>{
  let finish;
  const {app,deps,press}=fixture(t),stopped=[];
  deps.agent.session=()=>({prepare:async()=>{},close:async()=>{},analyze:()=>new Promise(resolve=>{finish=()=>resolve(draft({title:'Late'}));})});
  await press('A');
  assert.equal(await press('\x1b'),'close');
  assert.deepEqual([app.running(),app.providers()],[true,['claude']]);
  finish();await settle();finish();await settle();
  assert.deepEqual([app.running(),app.providers(),app.summary()],[false,[],'2 to decide']);
  app.opened();
  assert.equal(await press('q'),'close');
  const other=fixture(t);
  let fail;
  other.deps.agent.session=()=>({prepare:async()=>{},close:async()=>{stopped.push('closed');},analyze:()=>new Promise((_,reject)=>{fail=reject;})});
  const running=createNewIssuesView({...other.deps,stop:async()=>{stopped.push('stop');if(stopped.length>1)fail(Error('stopped'));}});
  running.key('A');await settle();
  await running.halt();
  assert.deepEqual([stopped,running.running(),running.rows().some(row=>row.entry.error)],[['stop','stop','closed'],false,false]);
});

test('project files are found by name and other folders by path',t=>{
  const {dir}=folder(t);
  for(const name of ['docs','node_modules','.git'])mkdirSync(join(dir,name));
  for(const name of ['docs/plan notes.md','node_modules/readme.md','.git/x.md','docs/a.png','b.txt'])writeFileSync(join(dir,name),'x');
  const names=(query,...rest)=>findFiles(dir,query,...rest).map(file=>file.label);
  assert.deepEqual(names(''),['todo.md','b.txt','docs/plan notes.md']);
  assert.deepEqual(names('plan'),['docs/plan notes.md']);
  assert.deepEqual(names('./'),['./b.txt','./todo.md','./docs/','./node_modules/']);
  assert.deepEqual(names('~/docs/pl',dir),['~/docs/plan notes.md']);
  assert.equal(findFiles(dir,join(dir,'docs/plan\\ notes.md '))[0].path,join(dir,'docs/plan notes.md'),'a dropped path');
  assert.throws(()=>inspect(join(dir,'docs')),/Choose a file/);
  writeFileSync(join(dir,'bin.txt'),Buffer.from([0,1,255]));
  assert.throws(()=>inspect(join(dir,'bin.txt')),/not a text file/);
});

test('the list an agent finds is bounded, and the file travels on stdin',async()=>{
  assert.deepEqual(parseItems('Here: {"items":[{"text":" A\\u001b[31m ","section":"S\\nx"},{"text":""},{"x":1}]}'),[{text:'A [31m',section:'S x'}]);
  assert.equal(parseItems(JSON.stringify({items:Array(90).fill({text:'x'})})).length,60);
  assert.throws(()=>parseItems('none'),/readable list/);
  let asked;
  const agent=draftAgent('o/r',{state:async()=>({agent:'running',proxy:'running',auth:true}),ask:async(...args)=>{asked=args;return '{"items":[{"text":"Do it"}]}';}});
  assert.deepEqual(await agent.extract('codex',{name:'n.txt',text:'secret'}),[{text:'Do it',section:''}]);
  assert.equal(asked[0],'codex');assert.match(asked[1],/"content":"secret"/);assert.doesNotMatch(asked[2],/secret/);
});

test('one agent handles a file in order, and at most two agents draft at once',async t=>{
  const {app,sources,deps,press,screen}=fixture(t),log=[],open=[];
  sources.addIdea('Idea one');sources.addIdea('Idea two');
  deps.agent.session=(provider,slot)=>{
    log.push(provider+' '+slot);
    return {prepare:async()=>{},close:async()=>{log.push('close '+slot);},analyze:({item})=>new Promise(resolve=>{log.push(slot+' '+item.text);open.push(()=>resolve(draft({title:item.text})));})};
  };
  app.opened();
  await press('A');
  assert.deepEqual(log,['claude 1','claude 2','1 Add sound','2 Idea one']);
  assert.match(screen(150),/Claude · todo\.md · .*1 queued {2}\| {2}Claude · Your idea .*1 more waiting *\nAnalyzing 4 items/);
  await press('p','2');
  open.shift()();await settle();
  assert.equal(log.at(-1),'1 Dark mode','the same session continues with the file');
  await press('D','2');
  assert.match(screen(),/Two agents are drafting already/);
  await press('r');
  assert.match(screen(150),/todo\.md stays with Claude until it is done/);
  open.shift()();await settle();
  assert.deepEqual(log.slice(-3),['close 2','claude 2','2 Idea two']);
});

test('a session continues in both CLIs, restarts after a failure and is deleted at the end',async()=>{
  assert.deepEqual(codexTurn('{"type":"thread.started","thread_id":"t1"}\nnoise\n{"item":{"type":"agent_message","text":"a"}}\n{"item":{"type":"agent_message","text":"b"}}'),{id:'t1',message:'b'});
  for(const provider of ['claude','codex']){
    const turns=[],removed=[],kinds=[];
    let broken=false;
    const session=draftAgent('o/r',{schedule:async(kind,options,go)=>{kinds.push(kind);return go({id:'job'});},run:async(args,input)=>{
      if(args.includes('forget')){removed.push(args.at(-1));return '';}
      turns.push({resume:args.includes('--resume')||args.includes('resume'),input});
      if(broken)throw Error('failed');
      return provider==='claude'?JSON.stringify(draft()):'{"type":"thread.started","thread_id":"t'+turns.length+'"}\n'+JSON.stringify({item:{type:'agent_message',text:JSON.stringify(draft())}});
    }}).session(provider,1);
    const input={item:{text:'x'},others:['other item'],issues:[]};
    await session.analyze(input);await session.analyze(input);
    broken=true;await assert.rejects(session.analyze(input));
    broken=false;await session.analyze(input);
    await session.close();await session.close();
    assert.deepEqual(turns.map(turn=>turn.resume),[false,true,true,false]);
    assert.match(turns[0].input,/other item/);
    assert.match(turns[1].input,/next item of the same file/);assert.doesNotMatch(turns[1].input,/other item/);
    assert.equal(new Set(removed).size,2);
    assert.deepEqual([...new Set(kinds)],['draft']);
  }
});

test('the issue list learns what happened while the view was closed',async t=>{
  const {deps,dir}=fixture(t),said=[];
  let end;
  deps.agent.session=()=>({prepare:async()=>{},close:async()=>{},analyze:()=>new Promise((resolve,reject)=>{end={resolve,reject};})});
  deps.agent.extract=()=>new Promise((resolve,reject)=>{end={resolve,reject};});
  writeFileSync(join(dir,'notes.txt'),'We want sound.');
  const app=createNewIssuesView({...deps,announce:text=>said.push(text)});
  const press=async(...keys)=>{for(const k of keys){app.key(k);await settle();}},screen=()=>plain(app.render(180,40));
  assert.equal(app.summary(),'2 to draft');
  app.opened();
  await press('A','\x1b');
  assert.equal(app.summary(),'drafting');
  end.resolve(draft({title:'One'}));await settle();
  assert.equal(app.summary(),'drafting · 1 to decide');
  assert.deepEqual(said,[],'one message per file');
  end.reject(Error('no answer'));await settle();
  assert.equal(app.summary(),'1 failed · 1 to decide');
  assert.deepEqual(said,['todo.md: 1 draft ready, 1 failed · no answer']);
  app.opened();assert.match(screen(),/todo\.md: 1 draft ready, 1 failed · no answer/);
  await press('\x1b');app.opened();assert.match(screen(),/1 draft ready/,'stays until a key is used here');
  await press('\x1b[A','a');
  assert.equal(app.summary(),'1 failed · 1 to create');
  assert.equal(createNewIssuesView(deps).summary(),'1 failed · 1 to create','also after a restart');
  await press('i','note','\r','2','\x1b');
  end.reject(Error('signed out'));await settle();
  assert.equal(app.summary(),'2 failed · 1 to create');
  assert.match(said[1],/Reading notes\.txt failed · signed out/);
  app.opened();assert.match(screen(),/Reading notes\.txt failed/);
  assert.equal(app.summary(),'1 failed · 1 to create');
  await press('i','note','\r','2','\x1b');
  end.resolve([{text:'Add music',section:''}]);await settle();
  assert.match(said[2],/Found 1 possible issue in notes\.txt/);
  assert.equal(app.summary(),'1 failed · 1 to create · 1 to draft');
  app.opened();assert.match(screen(),/Found 1 possible issue/);
});

test('the wheel moves along the items or scrolls the preview, by where the pointer is',t=>{
  const {app,screen}=fixture(t,{text:Array.from({length:12},(_,i)=>'- Item '+i+' '+'word '.repeat(300)).join('\n')});
  screen(60,24);
  app.wheel(6,app.s.paneTop+2);screen(60,24);assert.deepEqual([app.s.index,app.s.scroll],[0,6]);
  app.wheel(6,app.s.paneTop);assert.deepEqual([app.s.index,app.s.scroll],[2,0]);
  app.wheel(-30,1);assert.equal(app.s.index,0);
});
