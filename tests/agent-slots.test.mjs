import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {bucketOf,freeSlots} from '../src/agent-capacity.mjs';
import {dashboard as s,linkedPrs,poll,progress} from '../src/dispatcher.mjs';
import {createConsole} from '../src/pr-console.mjs';
import {registry} from '../src/resource-registry.mjs';
import {fakePosts} from './fake-check.mjs';

const claude='agent:claude',codex='agent:codex',head='a'.repeat(40);
const until=async done=>{for(let i=0;i<400&&!done();i++)await wait(25);assert.ok(done(),'in time');};

test('what changes code is development, and what only reads is a review',()=>{
  const kinds=list=>list.map(work=>bucketOf({work}));
  assert.deepEqual(new Set(kinds(['work','fix','pipeline','proposal','discussion'])),new Set(['development']));
  assert.deepEqual(new Set(kinds(['review','test'])),new Set(['review']));
  assert.equal(bucketOf({work:'discussion',bucket:'review'}),'review','a read-only discussion says so');
  const jobs=[{on:'pr',number:1,work:'review'},{on:'issue',number:2,work:'review'},{on:'issue',number:3,work:'work'}];
  assert.deepEqual([freeSlots(jobs,'review'),freeSlots(jobs,'development')],[0,1]);
  assert.equal(freeSlots([{on:'pr',work:'restart'}],'review'),0,'nothing starts while the containers change');
});

// The real console with stand-ins for GitHub and Docker. The agents run until finish().
function setup(t,issues,prs=[]){
  const dir=fs.mkdtempSync(join(tmpdir(),'agent-slots-')),saved={PATH:process.env.PATH,DISPATCH_STATE_DIR:process.env.DISPATCH_STATE_DIR};
  const script=(name,text)=>fs.writeFileSync(join(dir,name),'#!/bin/sh\n'+text+'\n',{mode:0o755});
  const list=issues.map(([number,...labels])=>({number,title:'T'+number,url:'u',updatedAt:'1',body:'',state:'OPEN',assignees:[],labels:labels.map(name=>({name}))}));
  for(const item of list)fs.writeFileSync(join(dir,'issue-'+item.number),JSON.stringify(item));
  fs.writeFileSync(join(dir,'list'),JSON.stringify(list));
  fs.writeFileSync(join(dir,'prs'),JSON.stringify(prs.map(([number,issue])=>({number,url:'u',headRefName:'agent/issue-'+issue,headRefOid:head,labels:[],reviews:[],reviewRequests:[],statusCheckRollup:[],closingIssuesReferences:[]}))));
  script('gh','cd "'+dir+'"\ncase "$1 $2" in "issue list") cat list;; "issue view") cat "issue-$3";; "issue edit") ;; "pr list") cat prs;; "pr view") echo "{\\"baseRefName\\":\\"main\\",\\"headRefOid\\":\\"'+head+'\\",\\"comments\\":[],\\"reviews\\":[]}";; api*issues/*) echo "{\\"author_association\\":\\"OWNER\\"}";; api*) echo "[]";; *) echo "no $*" >&2; exit 1;; esac');
  script('docker','case "$1 $2" in "container inspect") case "$*" in *State.Status*) echo running;; *.Mounts*) case "$*" in *codex*) echo branch-valet-codex-auth;; esac;; esac;; "image inspect") echo same;; "volume inspect") case "$3" in issue-dispatcher-*) exit 1;; esac;; esac');
  script('node','case "$1" in *implementation.mjs|*scheduled-agent.mjs) while [ ! -e "'+dir+'/finish" ]; do sleep 0.05; done; exit 1;; esac\nexec "'+process.execPath+'" "$@"');
  Object.assign(process.env,{PATH:dir+':'+saved.PATH,DISPATCH_STATE_DIR:dir});
  Object.assign(s,{repo:'o/r',sel:0,autoDispatch:true,paused:false,launching:false,approval:null,recovered:true,issues:[]});
  s.runners.clear();s.containerStates={};s.sessionIssues.clear();s.recoveryIssues.clear();linkedPrs().set([]);
  const active=()=>[...s.runners.values()].filter(r=>['running','reviewing'].includes(r.status));
  t.after(async()=>{s.autoDispatch=false;fs.writeFileSync(join(dir,'finish'),'');await until(()=>!s.launching&&!s.autoScheduling&&!active().length);await wait(50);
    for(const [name,value] of Object.entries(saved))if(value===undefined)delete process.env[name];else process.env[name]=value;
    s.runners.clear();s.issues=[];s.containerStates={};linkedPrs().set([]);fs.rmSync(dir,{recursive:true,force:true});});
  return {async round(){await poll();await wait(20);await until(()=>!s.launching&&!s.autoScheduling);return active().map(r=>r.issue+' '+r.agent.slice(6)+' '+r.kind).sort();}};
}

test('a review by an agent never holds up its issues, and Auto Send fills both kinds of slots',async t=>{
  const ready='status:ready',review='status:in-review',level='model:standard';
  const {round}=setup(t,[[54,codex,ready,level],[68,codex,ready,level],[70,codex,ready,level],[45,claude,review],[46,claude,review],[47,claude,review],[80,claude,ready,level]],[[58,45],[59,46],[60,47]]);
  const all=['45 codex review','46 codex review','54 codex work','68 codex work','80 claude work'];
  assert.deepEqual(await round(),all);
  assert.deepEqual(await round(),all,'the third of each kind waits');
  const {capacity}=progress(),own=capacity.agents.find(item=>item.agent==='codex');
  assert.deepEqual([own.development.free,own.reviews.free],[0,0]);
  const other=capacity.agents.find(item=>item.agent==='claude');assert.deepEqual([other.development.free,other.reviews.free],[1,2]);
});

test('work on issues and on PRs shares the slots, and two updates of one agent run side by side',async()=>{
  const make=number=>({number,title:'T',state:'OPEN',isDraft:false,isCrossRepository:false,headRefOid:head,baseRefOid:'b'.repeat(40),headRefName:'topic-'+number,baseRefName:'main',owners:['codex'],labels:[{name:'agent:codex'}],
    reviews:[{authorAssociation:'OWNER',state:'COMMENTED',commit:{oid:head},body:'x'}],reviewRequests:[],statusCheckRollup:[],closingIssuesReferences:[]});
  const prs=[31,32,33].map(make),ends=[];let issues=[];
  const app=createConsole({repo:'o/slots',posts:fakePosts('o/slots'),paint(){},git:{list:async()=>prs,view:async number=>prs.find(pr=>pr.number===number)},
    rework:()=>new Promise(resolve=>ends.push(resolve)),embed:{list:true,busy:()=>'',reviewRequest:()=>null,agentJobs:provider=>provider==='codex'?issues:[],pushed(){}}});
  await app.refresh();
  const offered=number=>app.remote(prs.find(pr=>pr.number===number)).filter(item=>item.agent==='codex'&&item.action==='send-back')[0];
  const first=offered(31).run();await until(()=>ends.length===1);
  const second=offered(32).run();await until(()=>ends.length===2);
  assert.deepEqual([...app.s.busy.values()].map(job=>[job.provider,job.number]),[['codex',31],['codex',32]]);
  assert.equal(offered(33).blocked,'Codex is busy with PR 31 and PR 32, and it takes 2 development jobs at a time');
  ends[0]('');await first;
  assert.deepEqual([...app.s.busy.values()].map(job=>job.number),[32],'the end of one leaves the other');
  assert.ok(offered(33).run);
  issues=[{on:'issue',number:54,work:'work'}];
  assert.equal(offered(33).blocked,'Codex is busy with issue 54 and PR 32, and it takes 2 development jobs at a time');
  issues=[{on:'issue',number:54,work:'review'}];assert.ok(offered(33).run,'a review of an issue is not development');
  ends[1]('');await second;assert.equal(app.s.busy.size,0);
});

test('the turn of an issue review counts as a review of its PR, and a discussion as development',async t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'agent-turn-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(join(dir,'docker'),'#!/bin/sh\nexec sleep 5\n',{mode:0o755});
  const launcher=fileURLToPath(new URL('../src/scheduled-agent.mjs',import.meta.url));
  for(const [action,expected,mode=''] of [[['review','key','45','prompt','58'],{bucket:'review',reviewTarget:'o/r#58'}],[['discuss','key','45','prompt'],{bucket:'development'}],[['discuss','key','45','prompt'],{bucket:'review'},'read-only']]){
    const state=join(dir,action[0]+mode),jobs=()=>registry(join(state,'resources')).read().jobs.filter(job=>job.kind==='agent');
    const child=spawn(process.execPath,[launcher,'codex','o/r','45','exec','-i','box','/usr/local/bin/agent-entrypoint',...action],{env:{...process.env,PATH:dir+':'+process.env.PATH,DISPATCH_STATE_DIR:state,DISPATCH_DISCUSSION:mode},stdio:'ignore',detached:process.platform!=='win32'});
    try{
      // A discussion first takes its checkout, which needs a reading of Docker.
      if(action[0]==='discuss'){fs.writeFileSync(join(dir,'docker'),'#!/bin/sh\ncase "$1" in info) echo 17179869184;; stats) ;; *) exec sleep 5;; esac\n',{mode:0o755});}
      await until(()=>jobs().length);
      const {bucket,reviewTarget}=jobs()[0];assert.deepEqual({bucket,...(reviewTarget?{reviewTarget}:{})},expected);
    }finally{
      const stopped=new Promise(resolve=>child.once('close',resolve));
      if(child.exitCode===null&&child.signalCode===null){
        if(process.platform==='win32')child.kill('SIGKILL');else process.kill(-child.pid,'SIGKILL');
        await stopped;
      }
    }
  }
});
