import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// COPY keeps the host's modes. A file that only its owner can read on the host
// must not stop the agent, which runs as another user inside the image.
test('the agent image sets the modes of every file it copies',()=>{
  const file=readFileSync('tools/agent-sandbox/Dockerfile','utf8').replace(/\\\n\s*/g,'');
  const fixed=[...file.matchAll(/chmod (?:-R )?(?:0555|a\+rX) ([^&\n]+)/g)].flatMap(x=>x[1].trim().split(/\s+/));
  const copies=[...file.matchAll(/^COPY (.+)$/gm)].map(x=>x[1].split(/\s+/));
  assert.ok(copies.length);
  for(const parts of copies)
    if(!parts[0].startsWith('--chmod='))assert.ok(fixed.includes(parts.at(-1).replace(/\/$/,'')),'no mode set for '+parts.at(-1));
});
