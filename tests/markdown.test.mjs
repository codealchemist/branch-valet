import test from 'node:test';
import assert from 'node:assert/strict';
import {stripVTControlCharacters as plain} from 'node:util';
import widthOf from 'string-width';
import {literalLines,markdown} from '../src/markdown.mjs';
import {fakePosts} from './fake-check.mjs';
import {createConsole} from '../src/pr-console.mjs';

test('Markdown formats headings, lists, tasks, links and quoted text',()=>{
 const lines=markdown('## Plan\n- [x] **Done**\n- [ ] Next\n  - *nested*\n\n> [guide](https://example.com)',60).map(plain);
 assert.deepEqual(lines,['▸ Plan','☑ Done','☐ Next','  • nested','','│ guide (https://example.com)']);
});
test('code keeps indentation, terminal commands are removed, and literals stay literal',()=>{
 const source='## Test\n~~~js\n  **literal**\n~~~\n\n\x1b[2Jsafe\x1b]52;c;bad\x07';
 const lines=markdown(source,30);
 assert.ok(lines.map(plain).includes('┃   **literal**'));
 assert.doesNotMatch(lines.join(''),/\x1b\[2J|52;c;bad/);
 assert.deepEqual(literalLines('## Test\n  **literal**',30),['## Test','  **literal**']);
});
test('tables reflow by terminal width, including wide characters',()=>{
 const source='| Name | Result |\n|---|---|\n| 測試 | **Passed** |';
 const wide=markdown(source,40).map(plain);
 assert.match(wide.join('\n'),/Name.*│.*Result/);
 assert.equal(widthOf(wide[0]),widthOf(wide[2]));
 const narrow=markdown(source,12).map(plain);
 assert.ok(narrow.every(line=>widthOf(line)<=12));
 assert.match(narrow.join(' '),/Passed/);
});
test('PR review and report use Markdown without altering publication text or test output',async()=>{
 const pr={number:1,title:'Test',state:'OPEN',owners:['codex'],headRefOid:'1234',baseRefOid:'abcd',
   labels:[{name:'tester:claude'}],reviews:[{body:'## Review',authorAssociation:'OWNER',state:'COMMENTED'}],reviewRequests:[],
   statusCheckRollup:[],closingIssuesReferences:[],files:[],body:'- [x] description'};
 let posted;
 const git={list:async()=>[pr],view:async()=>pr,verify:async()=>pr,diff:async()=>'',review:async(_,body)=>{posted=body;}};
 const app=createConsole({repo:'a/b',posts:fakePosts('a/b'),git,paint(){},runTests:async()=>({ok:true,log:'**raw**'}),analyze:async()=>'## Results\n**OK**'});
 await app.refresh();
 const screen=()=>plain(app.render(90,36));
 assert.match(screen(),/▸ Review/);
 assert.match(screen(),/☑ description/);
 await app.dispatch(pr,'test','claude');
 app.key('e');app.key('1');
 assert.match(screen(),/▸ Results/);
 assert.match(screen(),/\*\*raw\*\*/);
 app.key('P');await app.key('y');
 assert.match(posted,/## Results\n\*\*OK\*\*/);
 assert.doesNotMatch(posted,/raw|\x1b/);
});
