import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,existsSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assertIdle,migrate,needsMigration,plan} from '../src/migrate.mjs';

function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'migrate-test-')),home=join(root,'home'),temp=join(root,'tmp');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const dir of ['drafts','resources','git'])mkdirSync(join(home,'.issue-dispatcher',dir),{recursive:true});
  mkdirSync(temp);
  writeFileSync(join(home,'.issue-dispatcher','drafts','a.json'),'draft');
  writeFileSync(join(temp,'issue-dispatcher-key-6-1-work-claude-x.log'),'log');
  return {home,temp};
}
function fakeDocker(names,{fail,cut=[]}={}){
  const all=new Set(names),calls=[];
  return {all,calls,async docker(...args){
    calls.push(args);
    if(args[0]==='volume'){
      if(args[1]==='ls')return [...all].join('\n');
      if(args[1]==='create')all.add(args[2]);
      if(args[1]==='rm')all.delete(args[2]);
      return '';
    }
    if(args[0]==='ps')return 'issue-dispatcher-agent-claude\nother-issue-dispatcher-agent-claude\npostgres';
    if(args[0]==='image')return 'sha256:image';
    const text=args.join(' ');
    if(args.includes('-c'))return cut.find(name=>text.endsWith('echo '+name+'; fi'))||'';
    if(args[0]==='run'&&fail&&text.includes('source=issue-dispatcher-'+fail+','))throw Error('disk full');
    return '';
  }};
}
const quiet=()=>{};

test('migration copies volumes, folder and logs and keeps the old ones',async t=>{
  const {home,temp}=fixture(t),fake=fakeDocker(['issue-dispatcher-agent-claude-home','issue-dispatcher-codex-auth','postgres-data']);
  assert.equal(needsMigration(home),true);
  await migrate({docker:fake.docker,home,temp,say:quiet});
  assert.ok(['issue-dispatcher-agent-claude-home','branch-valet-agent-claude-home','issue-dispatcher-codex-auth','branch-valet-codex-auth'].every(name=>fake.all.has(name)));
  assert.deepEqual(fake.calls.find(args=>args[0]==='stop'),['stop','--time','10','issue-dispatcher-agent-claude']);
  assert.ok(fake.calls.filter(args=>args.includes('-ec')).every(args=>args.some(arg=>/source=issue-dispatcher-.*,readonly$/.test(arg))));
  assert.equal(readFileSync(join(home,'.branch-valet/drafts/a.json'),'utf8'),'draft');
  assert.equal(existsSync(join(home,'.branch-valet/resources')),false);
  assert.equal(existsSync(join(home,'.issue-dispatcher/drafts/a.json')),true);
  assert.equal(readFileSync(join(temp,'branch-valet-key-6-1-work-claude-x.log'),'utf8'),'log');
  assert.equal(needsMigration(home),false);
  const again=await plan({docker:fake.docker,home,temp});
  assert.deepEqual([again.volumes,again.folder,again.logs],[[],[],[]]);
});

test('a failed copy is removed and the next run continues',async t=>{
  const {home,temp}=fixture(t),names=['issue-dispatcher-agent-claude-workspace','issue-dispatcher-agent-claude-home'];
  const fake=fakeDocker(names,{fail:'agent-claude-home'});
  await assert.rejects(migrate({docker:fake.docker,home,temp,say:quiet}),/Could not copy issue-dispatcher-agent-claude-home\. disk full/);
  assert.equal(fake.all.has('branch-valet-agent-claude-home'),false);
  assert.ok(names.every(name=>fake.all.has(name)));
  assert.equal(needsMigration(home),true);
  const next=fakeDocker([...fake.all]);
  assert.deepEqual((await migrate({docker:next.docker,home,temp,say:quiet})).volumes,['agent-claude-home']);
  assert.equal(needsMigration(home),false);
});

test('finished new volumes are kept and interrupted ones are copied again',async t=>{
  const {home,temp}=fixture(t),fake=fakeDocker(['agent-codex-home','codex-auth'].flatMap(name=>['issue-dispatcher-'+name,'branch-valet-'+name]),{cut:['codex-auth']});
  assert.deepEqual((await migrate({docker:fake.docker,home,temp,say:quiet})).volumes,['codex-auth']);
});

test('migration waits for open consoles and running jobs',async t=>{
  const {home}=fixture(t);
  await assert.rejects(assertIdle({home,processes:async()=>'node /x/src/pr-dispatcher.mjs /repo'}),/Close every/);
  writeFileSync(join(home,'.issue-dispatcher/resources/jobs.json'),JSON.stringify({jobs:[{pid:7,label:'o/r issue #3'}]}));
  await assert.rejects(assertIdle({home,processes:async()=>'',live:()=>true}),/o\/r issue #3/);
  await assertIdle({home,processes:async()=>'',live:()=>false});
});
