import test from 'node:test';
import assert from 'node:assert/strict';
import {forwardTarget} from '../tools/agent-sandbox/agents/adapters/ollama/forward-routes.mjs';

test('the Ollama forwarder maps only supported model API routes to the fixed upstream',()=>{
  assert.equal(forwardTarget('GET','/api/tags')?.href,'http://host.docker.internal:11434/api/tags');
  assert.equal(forwardTarget('GET','/v1/models')?.href,'http://host.docker.internal:11434/v1/models');
  assert.equal(forwardTarget('POST','/v1/chat/completions?stream=true')?.href,
    'http://host.docker.internal:11434/v1/chat/completions?stream=true');
  assert.equal(forwardTarget('POST','/v1/completions')?.href,'http://host.docker.internal:11434/v1/completions');
  assert.equal(forwardTarget('POST','/v1/embeddings')?.href,'http://host.docker.internal:11434/v1/embeddings');
});

test('the Ollama forwarder rejects arbitrary, escaped and wrong-method routes',()=>{
  for(const [method,path] of [
    ['GET','/api/show'],['GET','/v1/chat/completions'],['POST','/v1/models'],
    ['POST','/v1/../api/show'],['POST','/v1/%2e%2e/api/show'],
    ['POST','/v1/chat/completions/../../api/show'],
    ['POST','http://attacker.example/v1/chat/completions']
  ])assert.equal(forwardTarget(method,path),undefined,method+' '+path);
});
