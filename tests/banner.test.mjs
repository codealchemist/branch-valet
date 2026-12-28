import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import stringWidth from 'string-width';
import {banner} from '../src/banner.mjs';
import {menuLines} from '../src/menu.mjs';
import {createSetup} from '../src/setup.mjs';

test('the drawing never leaves the terminal, and a narrow one gets only the name',()=>{
  assert.equal(banner(80).length,6);assert.equal(banner(50).length,4);assert.equal(banner(30).length,0);
  assert.equal(banner(80,5).length,4,'few rows');assert.equal(banner(80,3).length,0);
  for(let width=1;width<120;width++)for(const line of banner(width))assert.ok(stringWidth(line)<width,width+': '+line);
});

test('the start menu and the first-time screen show it, and the questions stay',()=>{
  const app=createSetup({project:{repo:'o/game',root:'/x/game'},agents:['claude'],choose:true,deps:{}});
  const has=lines=>lines.join('\n').includes('╠╩╗');
  assert.ok(has(app.lines(80,24)));assert.ok(has(menuLines({repo:'o/game',selected:0,height:24})));
  const {version}=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
  for(const lines of [app.lines(80,24),menuLines({repo:'o/game',selected:0,height:24})])assert.match(lines.join('\n'),RegExp('╩[^]*BranchValet v'+version.replaceAll('.','\\.')+' · '),'the version next to the name');
  for(const height of [12,16,18,20,24]){
    const lines=app.lines(80,height),text=lines.join('\n');
    assert.match(text,/Which agents[\s\S]*q quit/);
    if(has(lines))assert.ok(lines.length<=height,String(height));
  }
  assert.ok(!has(app.lines(80,15)));assert.ok(!has(menuLines({repo:'o/game',selected:0,height:12})));
});
