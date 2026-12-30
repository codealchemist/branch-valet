// A change of the adapters must not change by accident what the agents run. The commands
// were recorded before the adapters existed. See record-commands.mjs to record new ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

test('each agent gets the recorded command for every kind of turn',()=>{
  const now=JSON.parse(execFileSync(process.execPath,['tests/record-commands.mjs'],{encoding:'utf8'}));
  assert.deepEqual(now,JSON.parse(readFileSync('tests/fixtures/agent-commands.json','utf8')));
});
