import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createQueue, workerArgs} from '../src/blender.mjs';

test('jobs serialize across providers and failures release the queue', async () => {
  const events = [];
  const queue = createQueue(async id => {
    events.push('start ' + id);
    await new Promise(resolve => setTimeout(resolve, 10));
    events.push('stop ' + id);
    if (id === 'claude') throw Error('failed');
    return id;
  });
  const first = queue('claude'), second = queue('codex');
  await assert.rejects(first, /failed/);
  assert.equal(await second, 'codex');
  assert.deepEqual(events, ['start claude','stop claude','start codex','stop codex']);
});

test('worker does not mount host files or join a network', () => {
  assert.equal(workerArgs[workerArgs.indexOf('--network') + 1], 'none');
  assert.ok(workerArgs.includes('--read-only'));
  assert.ok(workerArgs.includes('--rm'));
  assert.ok(!workerArgs.some(arg => /^(--mount|--volume|-v|--privileged|--env)(=|$)/.test(arg)));
});
