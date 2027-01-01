import test from 'node:test';
import assert from 'node:assert/strict';
import {stripHtmlComments} from '../src/html-text.mjs';
import {personSteps} from '../src/story-person.mjs';

test('HTML comments are removed through their closing marker or end of input',()=>{
  assert.equal(stripHtmlComments('before<!-- hidden\ntext -->after'),'beforeafter');
  assert.equal(stripHtmlComments('before<!-- unfinished'),'before');
  assert.equal(stripHtmlComments('one<!-- a -->two<!-- b -->three'),'onetwothree');
});

test('person steps ignore text inside multiline or unfinished comments',()=>{
  const steps=personSteps({body:'<!--\nPerson’s step: hidden approval\n-->\nPerson’s step: actual work\n<!-- unfinished\nPerson’s step: hidden too'});
  assert.deepEqual(steps.unsaid,['actual work']);
});
