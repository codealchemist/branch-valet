import test from 'node:test';
import assert from 'node:assert/strict';
import {stripVTControlCharacters as plain} from 'node:util';
import {issuePrs,linkPrs} from '../src/issue-prs.mjs';
import {github} from '../src/pr-github.mjs';

const head='a'.repeat(40);
const pr=(number,extra={})=>({number,title:'Fix it',url:'https://example.invalid/'+number,headRefOid:head,headRefName:'agent/issue-7',baseRefName:'main',
  changedFiles:1,additions:2,deletions:1,reviews:[],reviewRequests:[],statusCheckRollup:[],closingIssuesReferences:[],...extra});
const verdict=(decision,sha=head)=>({state:'COMMENTED',commit:{oid:sha},submittedAt:'2026-12-22T10:00:00Z',body:'**Claude review · '+decision+'** · x'});
const passed={history:[{sha:head,result:'Passed'}],events:[{name:'Published',time:Date.parse('2026-12-22T09:00:00Z')}],provider:'codex'};
function links(prs,{issue=passed,state={}}={}){
  const result=issuePrs('o/r',{log:{read:()=>[]},store:(number,isPr)=>isPr?state:issue});
  result.set(prs);return result;
}

test('PRs are linked by closing reference or agent branch, never by a fork branch',()=>{
  const map=linkPrs([pr(1),pr(2,{headRefName:'topic',closingIssuesReferences:[{number:7},{number:8}]}),pr(3,{isCrossRepository:true}),pr(4,{headRefName:'other'})]);
  assert.deepEqual([...map].map(([issue,prs])=>[issue,prs.map(x=>x.number)]),[[7,[2,1]],[8,[2]]]);
});

test('a row shows the PR and the steps of its newest commit',()=>{
  const unset=issuePrs('o/r',{log:{read:()=>[]},store:()=>({})});
  assert.equal(unset.cell(7),'','not loaded yet');
  const list=links([pr(31,{closingIssuesReferences:[{number:7}],reviews:[verdict('REQUEST_CHANGES')]})]);
  assert.equal(list.cell(7),'#31    ✓ ✓ ✓ ✗');
  assert.equal(list.cell(7,false),'#31');
  assert.equal(list.cell(8),'—');
  assert.equal(links([pr(31),pr(30)]).cell(7,false),'#31+1');
});

test('the next step names the key that works in this console',()=>{
  const next=(extra,status='status:in-review',more)=>links([pr(31,extra)],more).summary(7,status).next;
  assert.match(next({}),/independent review · v$/);
  assert.match(next({reviews:[verdict('APPROVE','b'.repeat(40))]}),/new commits · v$/);
  assert.match(next({reviews:[verdict('APPROVE')]}),/merge on GitHub · f, then o$/);
  assert.equal(next({reviews:[verdict('REQUEST_CHANGES')]},'status:ready'),'Read the review · V, or send it back to its agent · w');
  assert.match(next({reviews:[verdict('REQUEST_CHANGES')]}),/V, then D to fix it$/);
  const edited={state:{proposal:{sha:'edit',expected:head}}};
  assert.match(next({reviews:[verdict('REQUEST_CHANGES')]},'status:ready',edited),/push the local update · V, then u$/);
  assert.deepEqual([links([pr(31)],edited).unpushed(7),links([pr(31)]).unpushed(7)],[true,false]);
  assert.equal(next({mergeable:'CONFLICTING'}),'Fix the conflicts · w');
  assert.match(next({mergeable:'CONFLICTING'},'status:ready'),/p, then x$/);
  assert.match(next({},undefined,{state:{pending:{kind:'security',items:['x']}}}),/p, then U$/);
  assert.equal(next({legacyPending:true}),'');
});

test('the PR view shows steps and history without keys of the other console',()=>{
  const list=links([pr(31,{mergeable:'CONFLICTING',closingIssuesReferences:[{number:7}],reviews:[verdict('APPROVE')]})]);
  const text=plain(list.lines(7,'status:in-review',100).join('\n'));
  assert.match(text,/PR #31 · Fix it\nagent\/issue-7 → main · 1 file \+2 -1/);
  assert.match(text,/✗ +Merge +Conflicts with main\n/);
  assert.match(text,/GitHub review · APPROVE[\s\S]*codex issue #7 +Published/);
  const approved=number=>pr(number,{reviews:[verdict('APPROVE')]});
  const both=plain(links([approved(30),approved(31)]).lines(7,'status:in-review',100).join('\n'));
  assert.match(both,/PR #31[\s\S]*PR #30[\s\S]*Next: Approve and merge on GitHub · o\n/);
  assert.equal(both.match(/Next:/g).length,1,'the flow shows the step of the newest one at the top');
  assert.deepEqual(list.lines(9,'',100),[]);
});

test('the PR list reuses issues the caller already read',async()=>{
  const calls=[];
  const result=await github('o/r',async args=>{calls.push(args[0]);return JSON.stringify([pr(1,{closingIssuesReferences:[{number:7}]})]);})
    .list([{number:7,labels:[{name:'agent:codex'},{name:'review:pending'}]}]);
  assert.deepEqual([calls,result[0].owners,result[0].legacyPending],[['pr'],['codex'],true]);
});
