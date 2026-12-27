import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawnSync} from 'node:child_process';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {heavyImages,imageRequest,isDocImage,linkedImages} from '../src/doc-images.mjs';
import {decide} from '../src/approvals.mjs';
import {workflow} from '../src/workflow.mjs';

const exec=promisify(execFile);
const tool=fileURLToPath(new URL('../tools/agent-sandbox/container/image-optimize',import.meta.url));
const python=process.env.TEST_PYTHON||'python3';
const skip=spawnSync(python,['-c','import PIL']).status===0?false:'needs Pillow';
const identity=['-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false'];
const folder=t=>{const dir=realpathSync(mkdtempSync(join(tmpdir(),'doc-images-')));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
// Smooth color with a little noise, which PNG stores badly, as in a 3D scene.
const draw=(file,extra='')=>{
  const result=spawnSync(python,['-c',`import sys
from PIL import Image
size=(900,600)
im=Image.merge('RGB',[Image.effect_noise(size,12),Image.linear_gradient('L').resize(size),Image.effect_noise(size,9)])
${extra}
im.save(sys.argv[1])`,file],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
};
const optimize=(...args)=>spawnSync(python,['-I',tool,...args],{encoding:'utf8'});
const size=file=>JSON.parse(spawnSync(python,['-c','import sys,json;from PIL import Image;im=Image.open(sys.argv[1]);print(json.dumps([im.format,im.size,im.mode,sorted(im.info)]))',file],{encoding:'utf8'}).stdout);

test('documentation images are told from the images of the app',()=>{
  for(const path of ['docs/captures/91-map.png','packages/web/docs/app/a.JPG','captures/x.webp','docs/public/a.png'])assert.ok(isDocImage(path),path);
  for(const path of ['public/screenshots/wide.jpg','public/icons/icon-512.png','src/docs/a.png','docs/plan.md','docs/demo.gif','art/render.png','tests/fixtures/docs/a.png'])assert.ok(!isDocImage(path),path);
  assert.ok(isDocImage('art/render.png',new Set(['art/render.png'])));
  assert.ok(!isDocImage('public/og.png',new Set(['public/og.png'])));
  assert.deepEqual(linkedImages('guide/a.md','![x](../art/my%20render.png "t") <img width="3" src="/art/b.jpg?raw=1"> ![y](https://example.com/c.png) [no](d.png) ![z](<e.webp>)'),
    ['art/my render.png','art/b.jpg','guide/e.webp']);
});

test('image-optimize writes a small WebP without metadata and leaves the original',{skip},t=>{
  const dir=folder(t),png=join(dir,'a.png'),webp=join(dir,'docs/captures/a.webp');
  draw(png,"im=im.resize((2400,1600))");
  const result=optimize(png,webp);
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/1920x1280 .* was 2400x1600/);
  assert.deepEqual(size(webp).slice(0,3),['WEBP',[1920,1280],'RGB']);
  assert.ok(!size(webp)[3].includes('exif'));
  assert.ok(statSync(webp).size<statSync(png).size/2);
  assert.ok(existsSync(png));
  assert.equal(statSync(webp).mode&0o777,0o644);
  draw(png,"im.putalpha(Image.linear_gradient('L').resize(size))");
  assert.equal(optimize(png).status,0);
  assert.equal(size(join(dir,'a.webp'))[2],'RGBA','transparency stays');
  assert.match(optimize(png,join(dir,'b.png')).stderr,/must end in \.webp/);
  assert.match(optimize(tool).stderr,/Cannot optimize the image/);
});

test('every unpublished commit is measured, and the output of the tool passes',{skip},async t=>{
  const dir=folder(t),git=async(...args)=>(await exec('git',['-C',dir,...identity,...args],{maxBuffer:8<<20})).stdout.trim();
  const commit=async()=>{await git('add','-A');await git('commit','-qm','x');return git('rev-parse','HEAD');};
  const measure=async blobs=>(await exec(python,['-I',tool,'--check',...blobs],{cwd:dir})).stdout.trim();
  await git('init','-q');mkdirSync(join(dir,'docs'));mkdirSync(join(dir,'public'));mkdirSync(join(dir,'art'));
  // The noise is the same in every run of Python, so this one needs another color.
  draw(join(dir,'docs/old.png'),'im=im.transpose(Image.Transpose.ROTATE_180)');
  const base=await commit();
  draw(join(dir,'docs/a map.png'));draw(join(dir,'public/og.png'));draw(join(dir,'art/render.png'));writeFileSync(join(dir,'README.md'),'![r](art/render.png)');
  const first=await commit(),heavy=sha=>heavyImages({git,measure,sha,published:[base,'']});
  assert.deepEqual((await heavy(first)).map(item=>[item.path,item.current]).sort(),[['art/render.png',true],['docs/a map.png',true]]);
  for(const name of ['docs/a map','art/render']){assert.equal(optimize(join(dir,name+'.png')).status,0);rmSync(join(dir,name+'.png'));}
  const second=await commit();
  assert.deepEqual((await heavy(second)).map(item=>item.current),[false,false],'the originals are still in the first commit');
  await git('reset','-q','--soft',base);
  const third=await commit();
  assert.deepEqual(await heavy(third),[]);
  const request=imageRequest(first,await heavy(first),base);
  assert.match(request,/"docs\/a map\.png" \d+ KB, about \d+ KB as WebP/);
  assert.ok(request.includes('Rebuild the commits after '+base));
});

// Runs the real host runner. gh, Docker and the agent are local stand-ins.
async function runner(t,agent,installed=true){
  const root=folder(t),dir=join(root,'work'),remote=join(root,'remote.git'),main=join(root,'main'),bin=join(root,'bin'),state=join(root,'state');
  for(const item of [main,dir,bin])mkdirSync(item);
  const at=path=>async(...args)=>(await exec('git',['-C',path,...identity,...args])).stdout.trim(),host=at(main),git=at(dir);
  await host('init','-q','-b','master');
  for(const [name,text] of Object.entries({'package.json':'{"name":"x","version":"1.0.0"}','package-lock.json':'{"name":"x","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"x","version":"1.0.0"}}}','.gitignore':'node_modules\n'}))writeFileSync(join(main,name),text);
  await host('add','.');await host('commit','-qm','base');
  const base=await host('rev-parse','HEAD');
  await exec('git',['clone','-q','--bare',main,remote]);
  await git('init','-q','-b','master');await git('remote','add','origin','https://github.com/o/r.git');
  writeFileSync(join(bin,'gh'),`#!/bin/sh
case "$*" in
  "repo view "*) echo '{"defaultBranchRef":{"name":"master"}}';;
  "api repos/o/r/commits/master") echo '{"sha":"${base}"}';;
  "issue view "*) echo '{"title":"The title"}';;
  "pr list "*|"api --paginate "*) echo '[]';;
  "pr create "*|"issue edit "*) ;;
  *) echo "unexpected gh $*" >&2; exit 1;;
esac
`);
  writeFileSync(join(bin,'docker'),`#!/bin/sh
case "$1 $*" in
  "info "*) echo 17179869184; exit;;
  "stats "*|"volume "*|"stop "*|"rm "*) exit;;
  "run "*"tar -czf -"*) cat > /dev/null; mkdir -p '${root}/deps/node_modules'; cd '${root}/deps'; echo x > package.json; echo x > package-lock.json; tar -czf - package.json package-lock.json node_modules; exit;;
  "run "*pr-tests-*) cat > /dev/null; exit;;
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
  return {publish,state:()=>store.read(),prompts:()=>readFileSync(join(root,'agent.log'),'utf8').split('\n=====\n').slice(0,-1),
    published:async()=>(await exec('git',['-C',remote,'log','--format=','--name-only','master..agent/issue-7'])).stdout.split('\n').filter(Boolean).sort()};
}
const COMMIT='mkdir -p docs; cp "$SHOT" docs/a.png; echo "![a](a.png)" > docs/a.md; git add .; git commit -qm work; echo "Did the work." > .git/dispatcher-ready\n';

test('the agent gets one turn to optimize its images, and the originals are never pushed',{skip},async t=>{
  const w=await runner(t,`case "$5" in
  *"image-optimize SOURCE"*) image-optimize docs/a.png; git rm -q docs/a.png; echo "![a](a.webp)" > docs/a.md; git reset -q --soft $BASE; git add .; git commit -qm work; echo "Did the work." > .git/dispatcher-ready;;
  *) ${COMMIT.trim()};;
esac
`);
  await w.publish();
  assert.equal(w.prompts().length,2);
  assert.match(w.prompts()[1],/"docs\/a\.png" \d+ KB/);
  assert.deepEqual(await w.published(),['docs/a.md','docs/a.webp']);
  assert.equal(w.state().failures,0);
  assert.equal(w.state().stage,'Published');
  assert.ok(w.state().events.some(event=>event.name==='Implementation · optimizing images'));
});

test('an agent that keeps heavy images, or a container without the tool, does not stop the work',{skip},async t=>{
  const again=await runner(t,`case "$5" in *"image-optimize SOURCE"*) echo "Did the work." > .git/dispatcher-ready;; *) ${COMMIT.trim()};; esac\n`);
  const stderr=await again.publish();
  assert.equal(again.prompts().length,3);
  assert.match(stderr,/still heavy: "docs\/a\.png"/);
  assert.deepEqual([again.state().stage,again.state().failures],['Published',0]);
  assert.ok(again.state().events.some(event=>event.name==='Implementation · 1 heavy image left'));

  const old=await runner(t,COMMIT,false),result=await old.publish();
  assert.equal(old.prompts().length,1);
  assert.match(result,/not checked: restart the agent containers/);
  assert.equal(old.state().stage,'Published');
});
