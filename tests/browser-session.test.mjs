import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {existsSync,readFileSync,rmSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {trustedManifests} from '../src/browser-session.mjs';
import {providerArgs} from '../src/pr-workers.mjs';

const exec=promisify(execFile),tool='tools/agent-sandbox/container/browser-tool';
const review={repo:'demo/sample',pr:9,base:'base',head:'head',branch:'agent/issue-4'};
// Contents of package.json and package-lock.json at each commit.
const github=commits=>async path=>{
  if(path.includes('/compare/base...head'))return JSON.stringify({merge_base_commit:{sha:'fork'}});
  const [,file,sha]=/contents\/(.+)\?ref=(.+)$/.exec(path);
  return commits[sha][file==='package.json'?0:1];
};
const none=()=>({});

test('a review installs the manifests of the base, the fork point or the owner\'s approval',async()=>{
  const api=github({base:['new','new-lock'],fork:['old','old-lock']});
  assert.deepEqual(await trustedManifests(['new','new-lock'],review,{api,state:none}),['new','new-lock']);
  assert.deepEqual(await trustedManifests(['old','old-lock'],review,{api,state:none}),['old','old-lock']);
  const approved=['added','added-lock'];
  const state=(number,isPr)=>number==='4'&&!isPr?{authorized:{pair:approved}}:{};
  assert.deepEqual(await trustedManifests(approved,review,{api,state}),approved);
});
test('a review never installs manifests that only the PR has',async()=>{
  const api=github({base:['new','new-lock'],fork:['old','old-lock']});
  for(const found of [['new','other-lock'],['mine','mine-lock'],['new','old-lock']])
    await assert.rejects(trustedManifests(found,review,{api,state:none}),/were not approved/);
  // An approval belongs to its issue. Another branch name must not borrow it.
  const state=(number,isPr)=>number==='4'&&!isPr?{authorized:{pair:['mine','mine-lock']}}:{};
  await assert.rejects(trustedManifests(['mine','mine-lock'],{...review,branch:'feature'},{api,state}),/were not approved/);
});
test('Codex may call the live browser tools without a prompt nobody can answer',()=>{
  const args=providerArgs('codex',true);
  assert.ok(args.includes('mcp_servers.live.default_tools_approval_mode="approve"'));
  assert.ok(args.includes('read-only'));
  assert.ok(!providerArgs('codex').some(arg=>arg.includes('approval_mode')));
});

async function relayed(answer,inspect){
  const lease=randomUUID();
  const relay=spawn('python3',[tool,'--relay'],{env:{...process.env,DISPATCH_LEASE:lease},stdio:['pipe','pipe','inherit']});
  try{
    for(let i=0;i<100&&!existsSync('/tmp/browser-'+lease+'.sock');i++)await new Promise(resolve=>setTimeout(resolve,50));
    const lines=createInterface({input:relay.stdout});
    const request=once(lines,'line').then(([line])=>{relay.stdin.write(JSON.stringify(answer)+'\n');return JSON.parse(line);});
    const reply=await exec('python3',[tool,'screenshot'],{env:{...process.env,DISPATCH_LEASE:lease}}).catch(error=>error);
    assert.deepEqual(await request,['screenshot']);
    inspect?.(reply.stdout.trim());
    return reply;
  }finally{relay.stdin.end();await once(relay,'close');rmSync('/tmp/browser-'+lease+'.sock',{force:true});rmSync('/tmp/browser-shots/'+lease,{recursive:true,force:true});}
}
test('the relay saves screenshots, so the caller needs no writable directory',async()=>{
  assert.doesNotMatch(readFileSync(tool,'utf8'),/tempfile/);
  let saved;
  const {stdout}=await relayed({image:Buffer.from('png').toString('base64')},path=>{saved=readFileSync(path,'utf8');});
  assert.match(stdout.trim(),/^\/tmp\/browser-shots\/[0-9a-f-]{36}\/\d+\.png$/);
  assert.equal(saved,'png');
});
test('a script prints its output and keeps its result as the exit code',async()=>{
  const failed=await relayed({exit:1,output:'2 tests failed'});
  assert.equal(failed.code,1);assert.match(failed.stdout,/2 tests failed\nexit code 1/);
  const passed=await relayed({exit:0,output:'All OK.'});
  assert.equal(passed.code,undefined);assert.match(passed.stdout,/All OK\.\nexit code 0/);
});
