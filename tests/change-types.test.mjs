import test from 'node:test';
import assert from 'node:assert/strict';
import {CHANGE_TYPES,pullType,typeChange,typeLabel,typeOf} from '../src/change-types.mjs';
import {labelDefinitions} from '../src/labels.mjs';

test('every type has a standard label that you can set by hand',()=>{
  for(const type of CHANGE_TYPES)assert.equal(labelDefinitions.find(label=>label.name===typeLabel(type))?.manual,true,type);
});
test('a type label wins over older labels, and other labels say nothing',()=>{
  assert.equal(typeOf(['enhancement','type:refactor']),'refactor');
  assert.equal(typeOf(['enhancement','cleanup']),'refactor');
  assert.deepEqual(['bug','fix','Documentation','chore','feature','enhancement'].map(name=>typeOf([name])),['fix','fix','docs','chore','feature','feature']);
  assert.equal(typeOf(['status:ready','agent:claude','constructor','question']),undefined);
});
test('a pull request has a type from its label, its issue or its title',()=>{
  assert.equal(pullType('Words',['type:docs'],['type:fix']),'docs');
  assert.equal(pullType('feat: x',[],['type:fix']),'fix');
  assert.equal(pullType('perf(map)!: x',[],['enhancement']),'fix');
  assert.equal(pullType('Words',[],['bug']),'fix');
  assert.equal(pullType('Words',[],[]),undefined);
});
test('setting a type replaces only other type labels',()=>{
  assert.deepEqual(typeChange(['enhancement','type:fix','agent:claude'],'docs'),{add:['type:docs'],remove:['type:fix']});
  assert.deepEqual(typeChange(['type:docs'],'docs'),{add:[],remove:[]});
});
