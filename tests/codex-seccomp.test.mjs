import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';

const added=['clone','mount','pivot_root','umount2','unshare'];
test('the filter of Codex refuses by default and adds only what its sandbox needs',()=>{
  const profile=JSON.parse(readFileSync('tools/agent-sandbox/codex-seccomp.json','utf8'));
  assert.equal(profile.defaultAction,'SCMP_ACT_ERRNO');
  const ours=profile.syscalls.filter(x=>/BranchValet/.test(x.comment||''));
  assert.equal(ours.length,1);assert.deepEqual(ours[0],{comment:ours[0].comment,names:added,action:'SCMP_ACT_ALLOW'});
  const open=profile.syscalls.filter(x=>x.action==='SCMP_ACT_ALLOW'&&!x.includes&&!x.args&&x!==ours[0]).flatMap(x=>x.names);
  for(const name of [...added,'setns','bpf','init_module'])assert.equal(open.includes(name),false,name);
});

// A container keeps the label it was created with. "gone" means that there is none.
function setup(t,agent){
  const dir=mkdtempSync(join(tmpdir(),'seccomp-')),file=name=>join(dir,name);
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file('docker'),`#!/bin/sh
cd '${dir}'
case "$1 $2" in
  "container inspect") case "$*" in *branch-valet-agent-*) if [ -e gone ]; then exit 1; fi;; esac
    case "$*" in *io.branch-valet.seccomp*) cat label 2>/dev/null;; *State.Status*) echo running;; *.Mounts*) if [ '${agent}' = codex ]; then echo branch-valet-codex-auth; fi;; *.Image*) echo same;; esac;;
  "image inspect") case "$*" in *.Id*) echo same;; esac;;
  "volume inspect") case "$3" in issue-dispatcher-*) exit 1;; esac;;
  exec*) case "$*" in *" node -e "*) if [ -e busy ]; then echo '[{"name":"codex","seconds":9}]'; else echo '[]'; fi;; esac;;
  "rm --force") echo "rm $3" >> log; touch gone;;
  "run --detach") rm -f gone; printf 'run' >> log; for x; do printf '|%s' "$x" >> log; case "$x" in io.branch-valet.seccomp=*) echo "\${x#*=}" > label;; esac; done; echo >> log;;
esac
`);
  chmodSync(file('docker'),0o755);
  return {set:(name,text='')=>writeFileSync(file(name),text),
    run:action=>spawnSync('sh',['tools/agent-sandbox/bin/agent-runtime.sh',action,agent],{encoding:'utf8',env:{...process.env,PATH:dir+':'+process.env.PATH,DISPATCH_STATE_DIR:dir,BRANCH_VALET_REPO:''}}),
    log(){let text='';try{text=readFileSync(file('log'),'utf8');}catch{}rmSync(file('log'),{force:true});return text.trim().split('\n').filter(Boolean);}};
}
test('a start replaces a Codex container without the filter, once',t=>{
  const docker=setup(t,'codex');
  assert.equal(docker.run('start').status,0);
  const [removed,made]=docker.log(),args=made.split('|');
  assert.equal(removed,'rm branch-valet-agent-codex');
  assert.match(args.find(x=>x.startsWith('seccomp=')),/tools\/agent-sandbox\/codex-seccomp\.json$/);
  assert.ok(args.includes('no-new-privileges:true'));assert.equal(args[args.indexOf('--cap-drop')+1],'ALL');
  assert.equal(docker.run('start').status,0);
  assert.deepEqual(docker.log(),[],'the new container stays');
  docker.set('label','older');docker.set('busy');
  assert.equal(docker.run('start').status,3,'work in the container is not interrupted');
  assert.deepEqual(docker.log(),[]);
});
test('the Claude container keeps the default filter',t=>{
  const docker=setup(t,'claude');
  assert.equal(docker.run('start').status,0);
  assert.deepEqual(docker.log(),[],'it is not replaced');
  docker.set('gone');
  assert.equal(docker.run('start').status,0);
  assert.doesNotMatch(docker.log().join('\n'),/seccomp/);
});
