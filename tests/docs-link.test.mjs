import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {docsLink,moreLine} from '../src/docs-link.mjs';
import {TOOLS,menuLines,press} from '../src/menu.mjs';
import {VERSION} from '../src/updates.mjs';

test('a link goes to the page of the installed version, and a checkout to main',()=>{
  assert.equal(docsLink('first-run.md',true),'https://github.com/codealchemist/branch-valet/blob/v'+VERSION+'/docs/first-run.md');
  assert.match(docsLink('first-run.md',false),/\/blob\/main\/docs/);
  assert.match(moreLine('releases.md#x',100),/releases\.md$/,'the section would not fit');
  assert.equal(moreLine('releases.md',60),'More: press m to open the page','a link is never cut');
});

test('only the release check, Duet and the setup have a page, and it exists',()=>{
  assert.deepEqual(TOOLS.filter(tool=>tool.more).map(tool=>tool.key),['c','r','s']);
  for(const {more} of TOOLS.filter(tool=>tool.more)){
    const [page,section]=more.split('#'),file=fileURLToPath(new URL('../docs/'+page,import.meta.url));assert.ok(existsSync(file),page);
    if(section)assert.ok(readFileSync(file,'utf8').split('\n').some(line=>/^#+ /.test(line)&&line.replace(/^#+ /,'').toLowerCase().replace(/ /g,'-')===section),section);
  }
  assert.ok(existsSync(fileURLToPath(new URL('../docs/first-run.md',import.meta.url))));
  assert.ok(press('m',3,'o/game').more);assert.ok(!press('m',0,'o/game').more);assert.ok(!press('m',3,'o/game').open);
  assert.match(menuLines({repo:'o/game',selected:3,width:110,height:30}).join('\n'),/More: https:\/\/github\.com\/\S+\/docs\/release-check\.md[^]*m more/);
  assert.doesNotMatch(menuLines({repo:'o/game',selected:0,width:110,height:30}).join('\n'),/More|m more/);
});
