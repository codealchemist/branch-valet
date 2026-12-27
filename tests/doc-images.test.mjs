import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {documentImages,heavyImages,imageRequest,isDocImage,linkedImages,screenshotRequest} from '../src/doc-images.mjs';
import {draw,exec,folder,identity,python,runner,skip,tool} from './image-runner.mjs';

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
  const first=await commit(),heavy=async sha=>heavyImages({git,measure,sha,images:(await documentImages({git,sha,published:[base,'']})).images});
  assert.deepEqual((await documentImages({git,sha:first,published:[base]})).added.sort(),['art/render.png','docs/a map.png']);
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

const KEEP='*"Screenshots are not published"*) echo "Did the work." > .git/dispatcher-ready;;';
const COMMIT='mkdir -p docs; cp "$SHOT" docs/a.png; echo "![a](a.png)" > docs/a.md; git add .; git commit -qm work; echo "Did the work." > .git/dispatcher-ready\n';

test('the agent gets a turn for screenshots and one to optimize the image that stays, and the originals are never pushed',{skip},async t=>{
  const w=await runner(t,`case "$5" in
  *"image-optimize SOURCE"*) image-optimize docs/a.png; git rm -q docs/a.png; echo "![a](a.webp)" > docs/a.md; git reset -q --soft $BASE; git add .; git commit -qm work; echo "Did the work." > .git/dispatcher-ready;;
  ${KEEP}
  *) ${COMMIT.trim()};;
esac
`);
  await w.publish();
  assert.equal(w.prompts().length,3);
  assert.match(w.prompts()[1],/Screenshots are not published/);
  assert.match(w.prompts()[2],/"docs\/a\.png" \d+ KB/);
  assert.deepEqual(await w.published(),['docs/a.md','docs/a.webp']);
  assert.equal(w.state().failures,0);
  assert.equal(w.state().stage,'Published');
  assert.ok(w.state().events.some(event=>event.name==='Implementation · changing images'));
});

test('an agent that keeps heavy images, or a container without the tool, does not stop the work',{skip},async t=>{
  const again=await runner(t,`case "$5" in *"image-optimize SOURCE"*|*"Screenshots are not published"*) echo "Did the work." > .git/dispatcher-ready;; *) ${COMMIT.trim()};; esac\n`);
  const stderr=await again.publish();
  assert.equal(again.prompts().length,4);
  assert.match(stderr,/still heavy: "docs\/a\.png"/);
  assert.deepEqual([again.state().stage,again.state().failures],['Published',0]);
  assert.ok(again.state().events.some(event=>event.name==='Implementation · 1 heavy image left'));

  const old=await runner(t,`case "$5" in ${KEEP} *) ${COMMIT.trim()};; esac\n`,{installed:false}),result=await old.publish();
  assert.equal(old.prompts().length,2);
  assert.match(result,/not checked: restart the agent containers/);
  assert.equal(old.state().stage,'Published');
});

test('screenshots leave the commits before Privacy, so nothing has to be accepted',{skip},async t=>{
  const w=await runner(t,`case "$5" in
  *"Screenshots are not published"*) git reset -q --soft $BASE; git rm -rqf docs; git commit -qm work; echo "Did the work." > .git/dispatcher-ready;;
  *) mkdir -p docs/captures; cp "$SHOT" docs/captures/1.png; echo x > code.js; git add .; git commit -qm work; echo "Did the work." > .git/dispatcher-ready;;
esac
`);
  await w.run();
  const [first,second]=w.prompts();
  assert.match(first,/Never commit or publish a screenshot, also when the task asks for one/);
  assert.match(second,/adds images: "docs\/captures\/1\.png"/);
  assert.equal(w.prompts().length,2);
  assert.deepEqual(await w.published(),['code.js']);
  assert.deepEqual([w.state().stage,w.state().failures,w.state().pending],['Published',0,undefined]);
  assert.match(screenshotRequest('abc',['a.png'],'base'),/Rebuild the commits after base/);
});
