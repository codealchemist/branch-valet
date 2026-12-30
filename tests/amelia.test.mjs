// How Amelia, BMAD's developer agent, builds an issue. The last tests run the real host
// runner, with local stand-ins for gh, Docker and the agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {alerts} from '../src/approvals.mjs';
import {ameliaGuide,ameliaStopped,ameliaWork,resultProblem} from '../src/amelia.mjs';
import {setup} from './work-runner.mjs';

const T='_bmad-output/epic-pay/tickets/',STORY=T+'story-pay.md',RESULT=T+'story-pay-result.md';
const story=(more='refined: true\n')=>`---\nid: 1\ntype: story\ntitle: Pay\n${more}---\n# Pay\n\nPay by card.\n`;
const BMAD={'_bmad/scripts/render_skill.py':'x','_bmad/method/scripts/tickets.py':'x','.claude/skills/bmad-agent-dev/SKILL.md':'x',
  '_bmad-output/epic-pay/epic-pay.md':'---\ntype: epic\ntitle: Payments\nrefined: true\n---\n',[T+'tickets.toml']:'[[entry]]\nid = 1\ntitle = "Pay"\n',[STORY]:story()};
const bmad={skill:'.claude/skills/bmad-agent-dev',store:'repo',names:{types:{epic:'epic',story:'story',spike:'spike',bug:'bug'},milestones:true,status:{backlog:'backlog','in-progress':'in-progress',review:'review'}},review:'',problems:[],old:[]};
const mark=(path=STORY,number='1.1')=>'<!-- branch-valet:story v1 story='+number+' path='+path+' commit='+'a'.repeat(40)+' -->\nText';
const issue=(more={})=>({number:7,html_url:'https://github.com/o/r/issues/7',author_association:'OWNER',labels:[],body:mark(),...more});
const work=(item=issue(),files=BMAD,own=bmad)=>ameliaWork({issue:item,bmad:own,paths:Object.keys(files),read:async list=>list.map(path=>({path,text:files[path]}))});

test('an issue leads to its approved story on the default branch, or the work stops',async()=>{
  assert.deepEqual(await work(),{skill:bmad.skill,number:7,story:'1.1',path:STORY,result:RESULT});
  assert.equal(await work(issue(),{'package.json':'{}'}),null,'BMAD is not on the default branch any more');assert.equal(await work(issue(),BMAD,null),null);
  assert.deepEqual(await work(issue({body:'Fix the footer'})),{skill:bmad.skill,number:7},'an issue without a story');
  assert.deepEqual(await work(issue({author_association:'NONE'})),{skill:bmad.skill,number:7},'anyone can copy the line');
  for(const [item,files,reason] of [[issue({body:mark(T+'story-old.md')}),BMAD,/not in the plan of the default branch/],[issue({body:mark(STORY,'1.2')}),BMAD,/not in the plan/],[issue(),{...BMAD,[STORY]:story('refined: false\n')},/1\.1 is not approved/],
    [issue(),{...BMAD,[RESULT]:'---\nticket: 1\nstatus: done\n---\n'},/already done/],[issue(),{...BMAD,[STORY]:story('refined: true\n')+'\nUnknown: which bank?'},/cannot be built yet\. It has an open question/],
    [issue(),{...BMAD,[STORY]:story()+"\n- **Person's step (before):** open the account.\n"},/1\.1 still needs you before it is built: open the account\./]])await assert.rejects(work(item,files),reason);
  const sofia={...bmad,store:'github'},tracked={...BMAD,[STORY]:story('refined: true\ntracker_id: "7"\n')};
  assert.equal((await work(issue({body:'By Sofia'}),tracked,sofia)).path,STORY);
  await assert.rejects(work(issue({body:'By Sofia',labels:[{name:'story'}]}),BMAD,sofia),/The story of issue #7 is not in the plan/);
  assert.equal((await work(issue({body:'A bug of today',labels:[{name:'bug'}]}),BMAD,sofia)).path,undefined);
});

test('the instructions name the skill by its path, the ticket, the record and the review level',()=>{
  const guide=ameliaGuide({skill:bmad.skill,number:7,story:'1.1',path:STORY,result:RESULT});
  for(const part of ['`.claude/skills/bmad-agent-dev/SKILL.md`','workflow.interactive=false','workflow.orchestrator=false','--set workflow.review=low','ticket `story-pay.md`','`issue: 7`','number of a pull request','.git/dispatcher-amelia.json','never push'])assert.ok(guide.includes(part),part);
  assert.doesNotMatch(ameliaGuide({skill:'x',number:7},{review:'high'}),/workflow\.review/,'the project chose its own');
  assert.match(ameliaGuide({skill:'x',number:7}),/No ticket belongs[\s\S]*`issue-7-result\.md`/);
  assert.match(ameliaGuide({skill:'x',number:7,result:RESULT},{again:true}),/^You are still Amelia/);
  assert.equal(ameliaStopped('{"status":"blocked","blocked_reason":"no\\nkey"}'),'no key');assert.equal(ameliaStopped('{"status":"built"}'),'');assert.equal(ameliaStopped('nonsense'),'');
});

test('only a record of this story and this issue is accepted',async()=>{
  const task={skill:'x',number:7,story:'1.1',path:STORY,result:RESULT};
  const check=(text,changed=[RESULT],own=task)=>resultProblem(own,{changed,read:async()=>text});
  const good='---\nissue: 7\nticket: 1\nstatus: built\n---\n';
  assert.equal(await check(good),'');assert.equal(await check(good.replace('ticket: 1','ticket: story-pay')),'');
  for(const [text,changed,reason] of [[null,[],/is missing/],[good.replace('built','in-progress'),[RESULT],/"in-progress"/],[good.replace('issue: 7\n',''),[RESULT],/does not have `issue: 7`/],[good.replace('ticket: 1','ticket: 2'),[RESULT],/another ticket, "2"/],
    [good,[RESULT,T+'story-other-result.md'],/another story was changed/],[good,[RESULT,STORY],/has to stay as it was approved/]])assert.match(await check(text,changed),reason);
  const free={skill:'x',number:7},path='_bmad-output/issue-7-result.md';
  assert.equal(await check('---\nissue: 7\nstatus: built\n---\n',['a.js',path],free),'');assert.match(await check(null,['a.js'],free),/`issue-7-result\.md` in the output folder/);
});

test('changes of the skills and scripts that agents follow go to the Security review',()=>{
  const pair=['{}','{}'],diff=path=>'diff --git a/'+path+' b/'+path+'\n--- a/'+path+'\n+++ b/'+path+'\n+Text\n';
  for(const path of ['_bmad/method/scripts/tickets.py','_bmad/custom/bmad-agent-dev.toml','.claude/skills/bmad-agent-dev/workflow.md','.agents/skills/x/SKILL.md'])assert.match(alerts(diff(path),pair,pair)[0],/^Execution-sensitive file/,path);
  assert.deepEqual(alerts(diff(RESULT),pair,pair),[]);
});

// The stand-in of the agent finds its place in the prompt, as the real one does.
const AGENT=`mkdir -p ${T}
echo ours > a.txt
if [ -e "$ROOT/blocked" ]; then echo '{"status":"blocked","blocked_reason":"The story needs a bank account."}' > .git/dispatcher-amelia.json; exit 0; fi
line="issue: 7"
case "$5" in *"is not right yet"*) ;; *) if [ -e "$ROOT/forgets" ]; then line="note: x"; fi;; esac
if [ -e "$ROOT/never" ]; then line="note: y"; fi
printf -- '---\\nticket: 1\\nstatus: built\\n%s\\n---\\n## Verification\\n' "$line" > ${RESULT}
git add .; git $ID commit -qm work
echo "Did the work." > .git/dispatcher-ready
`;
async function runner(t,options={}){
  const dir=mkdtempSync(join(tmpdir(),'amelia-')),file=join(dir,'bmad.json');t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,JSON.stringify(bmad));
  return setup(t,{agent:AGENT,files:BMAD,issue:issue(),env:{BRANCH_VALET_BMAD:file},...options});
}
test('Amelia builds the story and its record is in the pull request',async t=>{
  const w=await runner(t);await w.run();
  assert.equal(w.store.read().stage,'Published');assert.equal(w.prompts().length,1);
  const [prompt]=w.prompts();assert.match(prompt,/^Work as Amelia[\s\S]*Do it[\s\S]*Never change CHANGELOG\.md/);assert.doesNotMatch(prompt,/finish in this order/,"Amelia's own review takes that place");
  assert.match(await w.git('show',await w.published()+':'+RESULT),/issue: 7/);
});

test('a record that is not right is asked for once, and then the work stops',async t=>{
  const w=await runner(t);writeFileSync(join(w.root,'forgets'),'');await w.run();
  assert.equal(w.store.read().stage,'Published');assert.match(w.prompts()[1],/^You are still Amelia[\s\S]*does not have `issue: 7`/);
  const v=await runner(t);writeFileSync(join(v.root,'never'),'');
  await assert.rejects(v.run(),/Amelia finished without a correct record/);assert.equal(v.prompts().length,2);assert.equal(await v.published(),'');
});

test('blocked work says why, keeps its files and publishes nothing',async t=>{
  const w=await runner(t);writeFileSync(join(w.root,'blocked'),'');
  await assert.rejects(w.run(),/Amelia stopped: The story needs a bank account/);
  assert.match(w.store.read().reason,/^Amelia stopped: /);assert.equal(await w.git('status','--porcelain'),'M a.txt');assert.equal(await w.published(),'');
});

test('without BMAD 7, or without its story, nothing of this changes the work',async t=>{
  const w=await runner(t,{files:{},env:{}});await w.run();
  assert.doesNotMatch(w.prompts()[0],/Amelia/);assert.match(w.prompts()[0],/finish in this order/);
  const v=await runner(t,{issue:issue({body:mark(T+'story-old.md')})});
  await assert.rejects(v.run(),/not in the plan of the default branch/);assert.equal(v.prompts().length,0,'no agent runs');
});
