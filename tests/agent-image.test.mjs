import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// COPY keeps the host's modes. A file that only its owner can read on the host
// must not stop the agent, which runs as another user inside the image.
test('the agent image sets the modes of every file it copies',()=>{
  for(const name of ['Dockerfile','agent.Dockerfile'])modes(name);
});
function modes(name){
  const file=readFileSync('tools/agent-sandbox/'+name,'utf8').replace(/\\\n\s*/g,'');
  const fixed=[...file.matchAll(/chmod (?:-R )?(?:0555|a\+rX) ([^&\n]+)/g)].flatMap(x=>x[1].trim().split(/\s+/));
  const copies=[...file.matchAll(/^COPY (.+)$/gm)].map(x=>x[1].split(/\s+/));
  assert.ok(copies.length);
  for(const parts of copies)
    if(!parts[0].startsWith('--chmod='))assert.ok(fixed.some(place=>(parts.at(-1).replace(/\/$/,'')+'/').startsWith(place+'/')),'no mode set for '+parts.at(-1));
}

test('the image has uv and every package of the BMAD scripts, for both architectures',()=>{
  const files=readFileSync('tools/agent-sandbox/python/wheels.txt','utf8').split('\n').filter(line=>line&&!line.startsWith('#')).map(line=>line.split(' '));
  for(const [arch,sum,url,...more] of files){
    assert.deepEqual(more,[]);assert.match(arch,/^(any|x86_64|aarch64)$/);assert.match(sum,/^[0-9a-f]{64}$/);assert.match(url,/^https:\/\/files\.pythonhosted\.org\/packages\/[\w./-]+\.whl$/);
    // Debian bookworm has Python 3.11.
    if(arch!=='any')assert.ok(url.includes(arch)&&/-(cp311-cp311|py3-none)-manylinux/.test(url),url);
  }
  for(const arch of ['x86_64','aarch64'])assert.deepEqual(files.filter(([own])=>own==='any'||own===arch).map(([,,url])=>url.split('/').at(-1).split('-')[0]).sort(),['jinja2','markupsafe','pyyaml','uv']);
  const image=readFileSync('tools/agent-sandbox/Dockerfile','utf8');
  assert.match(image,/^FROM node:26-bookworm-slim@/m);assert.match(image,/^ENV UV_OFFLINE=1 UV_NO_INDEX=1 UV_FIND_LINKS=\/opt\/python-wheels UV_PYTHON_DOWNLOADS=never$/m);
  // A changed list makes the image outdated.
  const runtime=readFileSync('tools/agent-sandbox/bin/agent-runtime.sh','utf8');
  assert.match(runtime,/"\$tool_dir" Dockerfile python container agents\/GUIDE\.md;/);assert.match(runtime,/agent\.Dockerfile "agents\/adapters\/\$agent"/);
});
