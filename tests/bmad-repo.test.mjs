import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {describe,readBmad,ticketNames} from '../src/bmad-repo.mjs';
import {labelPlan,repositoryLabels} from '../src/labels.mjs';
import {readIssueLabels,statusLabels} from '../src/status-labels.mjs';

const SEVEN=['_bmad/scripts/render_skill.py','_bmad/method/scripts/tickets.py','.claude/skills/bmad-agent-dev/SKILL.md'];
const names=()=>ticketNames();

test('only BMAD 7 with its developer agent counts',()=>{
  assert.equal(describe(['.claude/skills/bmad-agent-dev/SKILL.md','_bmad/bmm/config.yaml']),null,'BMAD 6');
  assert.equal(describe(SEVEN.slice(0,2)),null,'without the agent');
  const found=describe(SEVEN);
  assert.deepEqual([found.skill,found.store,found.review,found.problems],['.claude/skills/bmad-agent-dev','repo','',[]]);
  assert.deepEqual(found.names.status,{backlog:'backlog','in-progress':'in-progress',review:'review'});
  const own=describe([...SEVEN,'.agents/skills/bmad-agent-dev/SKILL.md'],{'_bmad/custom/ticketing-store-config.toml':'[tickets]\nstore = "github"\n[tickets.types]\nstory = "user story"\nepic = ""\n[tickets.status]\nbacklog = "todo"\nin-progress = "doing"\nreview = "checking"\n','_bmad/custom/bmad-agent-dev.toml':'[workflow]\nreview = "high"\n'});
  assert.deepEqual([own.store,own.names.types.story,own.names.types.epic,own.names.status.review,own.review],['github','user story','','checking','high']);
});

test('names that do not fit leave the labels of BranchValet alone',()=>{
  for(const [tickets,reason] of [[{status:{backlog:'todo'}},/two of its names are the label "todo"/],[{status:{backlog:'x','in-progress':'status:ready',review:'y'}},/means something else/],
    [{types:{story:'Review'}},/two of its names/],[{types:{bug:'a,b'}},/no usable label/],[{types:{spike:'type:chore'}},/means something else/]])assert.match(ticketNames(tickets).problem,reason);
  assert.equal(ticketNames({status:{backlog:'x','in-progress':'status:in-progress',review:'status:in-review'}}).problem,undefined,'the same meaning is fine');
  const broken=describe(SEVEN,{'_bmad/custom/ticketing-store-config.toml':'[tickets\n'});
  assert.equal(broken.names,null);assert.match(broken.problems.join(' '),/cannot be read.*keeps its own status labels/);
});

test('it is read from the default branch, and the last answer stays without internet',async t=>{
  const root=mkdtempSync(join(tmpdir(),'bmad-repo-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const calls=[];let paths=SEVEN,fail='';
  const run=async(file,args)=>{
    calls.push(args.join(' '));if(fail)throw Object.assign(Error('x'),{stderr:fail});
    return {stdout:args[0]==='label'?JSON.stringify([{name:'status:in-progress'},{name:'status:ready'},{name:'bug'}]):JSON.stringify(paths)};
  };
  const read=(options={},project={repo:'o/r',base:'main'})=>readBmad(project,{run,root,...options});
  assert.deepEqual((await read()).bmad.old,['status:in-progress']);assert.match(calls[0],/git\/trees\/main\?recursive=1/);
  fail='error connecting';const last=await read();assert.equal(last.bmad.store,'repo');assert.match(last.problems[0],/last answer is used/);
  assert.match((await read({},{repo:'o/other',base:'main'})).problems[0],/works as without it/);
  const before=calls.length;assert.equal((await read({planning:{method:'none'}})).bmad,null);assert.equal(calls.length,before,'the project turned it off');
  fail='';paths=[];assert.deepEqual([(await read()).bmad,(await read()).problems],[null,[]]);
});

test('each change on GitHub leaves one status, in the words of BMAD',()=>{
  const by=statusLabels(names(),['status:in-progress','status:in-review','status:done']),edit=(add,remove=[])=>by.edit({add,remove});
  const after=(labels,add,remove)=>{const change=edit(add,remove);return [...labels.filter(name=>!change.remove.includes(name)),...change.add].sort();};
  assert.deepEqual(after(['story','backlog','status:ready'],['status:in-progress','agent:claude'],['status:ready']),['agent:claude','in-progress','story']);
  assert.deepEqual(after(['story','in-progress'],['status:in-review'],['status:in-progress']),['review','story']);
  assert.deepEqual(after(['story','status:in-progress'],['status:in-review'],['status:in-progress']),['review','story'],'a label from before goes too');
  assert.deepEqual(after(['story','review','review:complete'],['status:ready'],['status:in-review']),['in-progress','review:complete','status:ready','story'],'a correction');
  assert.deepEqual(after(['story','in-progress'],['status:ready'],['status:in-progress']),['backlog','status:ready','story'],'it never started');
  assert.deepEqual(after(['story','review'],['status:done'],['status:in-review']),['story'],'closed issues have no status');
  assert.deepEqual(edit(['priority:high'],['priority:low']),{add:['priority:high'],remove:['priority:low']},'other labels do not touch it');
  assert.deepEqual(statusLabels(names()).edit({add:['status:in-review'],remove:['status:in-progress']}).remove,['backlog','in-progress'],'gh refuses labels that the repository never had');
  assert.deepEqual(by.args(['issue','edit','7','--repo','o/r','--add-label','status:in-progress,agent:codex','--remove-label','status:ready']).slice(0,7),['issue','edit','7','--repo','o/r','--add-label','agent:codex,in-progress']);
});

test('the console reads both sets of names',()=>{
  const by=statusLabels(names());
  assert.deepEqual(by.read(['story','backlog','status:ready']),['story','status:ready']);
  assert.deepEqual(by.read(['In-Progress','bug']),['status:in-progress','bug']);
  assert.deepEqual(by.read(['review','review:pending']),['status:in-review','review:pending']);
  assert.deepEqual(by.read(['status:in-review','review']),['status:in-review']);
  assert.deepEqual(by.read(['status:ready','in-progress']),['status:ready'],'the start signal wins during a correction');
  assert.deepEqual(by.read(['status:ready','review']),['status:ready','status:in-review'],'two statuses are still a conflict');
  assert.equal(by.shown('status:in-review'),'review');
  assert.deepEqual(readIssueLabels({number:1,labels:[{name:'review'}]},by),{number:1,labels:[{name:'status:in-review'}]});
});

test('a repository without BMAD 7 keeps every label and command as it was',async()=>{
  const none=statusLabels(null),args=['issue','edit','7','--add-label','status:in-review'];
  assert.equal(none.args(args),args);assert.deepEqual(none.read(['review','backlog']),['review','backlog']);
  assert.ok(repositoryLabels().some(label=>label.name==='status:done'));assert.ok(!repositoryLabels().some(label=>label.name==='hitl'));
  const with7=repositoryLabels([{name:'story',color:'123456'}],names()).map(label=>label.name);
  assert.ok(['backlog','in-progress','review','epic','story','spike','bug','hitl','risk:high','status:ready','type:feature'].every(name=>with7.includes(name)));
  assert.ok(!with7.includes('status:in-review'));assert.equal(new Set(with7).size,with7.length);
  const plan=await labelPlan('o/r',async()=>'[{"name":"Bug","color":"ffffff","description":""}]',[],names());
  assert.ok(!plan.create.some(label=>label.name==='bug'),'GitHub ignores case');assert.deepEqual(plan.edit,[],'existing labels keep their colors');
});
