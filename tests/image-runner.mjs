// Runs the real host runner for the tests of images. gh, Docker and the agent are local stand-ins.
import assert from 'node:assert/strict';
import {execFile,spawnSync} from 'node:child_process';
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {decide} from '../src/approvals.mjs';
import {workflow} from '../src/workflow.mjs';

export const exec=promisify(execFile);
export const tool=fileURLToPath(new URL('../tools/agent-sandbox/container/image-optimize',import.meta.url));
export const python=process.env.TEST_PYTHON||'python3';
export const skip=spawnSync(python,['-c','import PIL']).status===0?false:'needs Pillow';
export const identity=['-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false'];
export const folder=t=>{const dir=realpathSync(mkdtempSync(join(tmpdir(),'doc-images-')));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
// Smooth color with a little noise, which PNG stores badly, as in a 3D scene.
export const draw=(file,extra='')=>{
  const result=spawnSync(python,['-c',`import sys
from PIL import Image
size=(900,600)
im=Image.merge('RGB',[Image.effect_noise(size,12),Image.linear_gradient('L').resize(size),Image.effect_noise(size,9)])
${extra}
im.save(sys.argv[1])`,file],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
};
// existing: the number of the pull request that the issue already has. upload: what gh
// does with --attach, as shell code.
export async function runner(t,agent,{installed=true,existing,upload='exit 0'}={}){
  const root=folder(t),dir=join(root,'work'),remote=join(root,'remote.git'),main=join(root,'main'),bin=join(root,'bin'),state=join(root,'state');
  for(const item of [main,dir,bin,join(root,'uploaded')])mkdirSync(item);
  const at=path=>async(...args)=>(await exec('git',['-C',path,...identity,...args])).stdout.trim(),host=at(main),git=at(dir);
  await host('init','-q','-b','master');
  for(const [name,text] of Object.entries({'package.json':'{"name":"x","version":"1.0.0"}','package-lock.json':'{"name":"x","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"x","version":"1.0.0"}}}','.gitignore':'node_modules\n'}))writeFileSync(join(main,name),text);
  await host('add','.');await host('commit','-qm','base');
  const base=await host('rev-parse','HEAD');
  await exec('git',['clone','-q','--bare',main,remote]);
  await git('init','-q','-b','master');await git('remote','add','origin','https://github.com/o/r.git');
  writeFileSync(join(bin,'gh'),`#!/bin/sh
echo "$(printf %s "$*" | tr '\\n' ' ')" >> '${root}/gh.log'
case "$*" in *" --attach "*)
  for item in "$@"; do case "$item" in ./*) cp "\${item%%#*}" '${root}/uploaded/' || exit 1;; esac; done
  ${upload};;
esac
case "$*" in
  "repo view "*) echo '{"defaultBranchRef":{"name":"master"}}';;
  "api repos/o/r/commits/master") echo '{"sha":"${base}"}';;
  "issue view "*) echo '{"title":"The title"}';;
  "pr list "*) echo '${existing?'[{"number":'+existing+'}]':'[]'}';;
  "pr view "*) echo '{"labels":[],"body":""}';;
  "api "*) echo '[]';;
  "pr create "*) echo 'https://github.com/o/r/pull/12';;
  "pr edit "*|"pr comment "*|"issue edit "*) ;;
  *) echo "unexpected gh $*" >&2; exit 1;;
esac
`);
  writeFileSync(join(bin,'docker'),`#!/bin/sh
case "$1 $*" in
  "info "*) echo 17179869184; exit;;
  "stats "*|"volume "*|"stop "*|"rm "*) exit;;
  "run "*"tar -czf -"*) cat > /dev/null; mkdir -p '${root}/deps/node_modules'; cd '${root}/deps'; echo x > package.json; echo x > package-lock.json; tar -czf - package.json package-lock.json node_modules; exit;;
  "run "*pr-tests-*) cat > /dev/null; exit;;
  "run "*"image-optimize /tmp/source"*) cat > '${root}/source'; '${python}' -I '${tool}' '${root}/source' '${root}/result.webp' > /dev/null && cat '${root}/result.webp'; exit;;
  "run "*) exec '${process.execPath}' '${fileURLToPath(new URL('./fake-scanner.mjs',import.meta.url))}' "$@";;
  "exec "*) shift;;
  *) echo "no docker $*" >&2; exit 9;;
esac
while :; do case "$1" in -w) shift 2;; -e) case "$2" in *=*) export "$2";; esac; shift 2;; -i) shift;; *) break;; esac; done
shift
cd '${dir}'
unset GIT_DIR TMPDIR
[ "$4" != open ] || set -- "$1" "$2" "$3" open '${dir}' "$6"
if [ "$1" = /usr/local/bin/agent-entrypoint ]; then printf '%s\\n=====\\n' "$5" >> '${root}/agent.log'; . '${root}/agent.sh'; exit 0; fi
case "$*" in *.git/hooks*) exit 0;; esac
exec "$@"
`);
  if(installed)writeFileSync(join(bin,'image-optimize'),`#!/bin/sh\nexec '${python}' -I '${tool}' "$@"\n`);
  for(const name of ['gh','docker',...(installed?['image-optimize']:[])])chmodSync(join(bin,name),0o755);
  draw(join(root,'shot.png'));
  writeFileSync(join(root,'agent.sh'),`git() { command git ${identity.join(' ')} "$@"; }\nSHOT='${root}/shot.png'\nBASE=${base}\n`+agent);
  const run=()=>exec(process.execPath,[fileURLToPath(new URL('../src/implementation.mjs',import.meta.url)),'box','image','key','work','claude','o/r','7','Do it'],{timeout:60000,env:{...process.env,
    PATH:bin+':'+process.env.PATH,DISPATCH_STATE_DIR:state,DISPATCH_MANUAL:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+remote+'.insteadOf',GIT_CONFIG_VALUE_0:'https://github.com/o/r.git'}});
  const store=workflow('o/r',7,false,state);
  // The owner looks at every new image before the push. By then it is optimized.
  const publish=async()=>{
    const {stderr}=await run().then(()=>assert.fail('published without the review'),error=>error),{pending}=store.read();
    assert.equal(pending?.kind,'privacy',stderr);
    decide(store,pending.id,new Set(pending.items.keys()),'');
    await run();
    return stderr;
  };
  return {publish,run,store,root,calls:()=>readFileSync(join(root,'gh.log'),'utf8').split('\n').filter(line=>/^pr (?:create|edit|comment)/.test(line)),
    state:()=>store.read(),prompts:()=>readFileSync(join(root,'agent.log'),'utf8').split('\n=====\n').slice(0,-1),
    published:async()=>(await exec('git',['-C',remote,'log','--format=','--name-only','master..agent/issue-7'])).stdout.split('\n').filter(Boolean).sort()};
}
