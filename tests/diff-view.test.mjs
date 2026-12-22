import test from 'node:test';
import assert from 'node:assert/strict';
import stringWidth from 'string-width';
import {parseDiff,prettyDiff} from '../src/diff-view.mjs';

const sample=`diff --git a/run.sh b/run.sh
old mode 100644
new mode 100755
index 111..222
--- a/run.sh
+++ b/run.sh
@@ -9,3 +9,3 @@ main
 keep
--- old flag
+++ new flag
 end
diff --git a/pic.png b/pic.png
new file mode 100644
Binary files /dev/null and b/pic.png differ
`;

test('hunk counts keep content that looks like headers, with its line numbers',()=>{
  const [file,image]=parseDiff(sample);
  assert.deepEqual(file.hunks[0].rows.map(row=>[row.sign,row.number,row.text]),
    [[' ',9,'keep'],['-',10,'-- old flag'],['+',10,'++ new flag'],[' ',11,'end']]);
  assert.deepEqual([file.added,file.removed,image.path],[1,1,'pic.png']);
});

test('modes, new files and binary changes stay visible',()=>{
  const text=prettyDiff(sample,60).lines.join('\n');
  assert.match(text,/▌ run\.sh {2}\+1 −1/);
  assert.match(text,/File mode 100644 → 100755/);
  assert.match(text,/New file/);
  assert.match(text,/Binary files/);
  assert.match(text,/10 - -- old flag/);
});

test('long and wide lines wrap inside the pane without losing text',()=>{
  const body='漢字🙂'.repeat(20)+'end';
  const {lines}=prettyDiff('diff --git a/a b/a\n@@ -0,0 +1 @@\n+'+body,30,{header:false});
  assert.ok(lines.every(line=>stringWidth(line)<=30));
  assert.equal(lines.slice(1).map(line=>line.slice(4).trimEnd()).join(''),body);
});

test('text that is not a diff is shown as is',()=>{
  assert.deepEqual(prettyDiff('No textual diff.',40).lines,['No textual diff.']);
});
