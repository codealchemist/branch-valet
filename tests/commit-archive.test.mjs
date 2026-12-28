// The package for the test containers holds exactly the files of the commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readlinkSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {archiveCommand} from '../src/commit-archive.mjs';

function setup(t){
  const root=mkdtempSync(join(tmpdir(),'archive-')),dir=join(root,'work'),out=join(root,'out');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(dir);mkdirSync(out);
  const git=(...args)=>execFileSync('git',['-C',dir,'-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false','-c','protocol.file.allow=always',...args],{encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
  git('init','-q');
  const pack=sha=>{const [command,args]=archiveCommand(join(dir,'.git'),sha);return execFileSync(command,args,{maxBuffer:64<<20,stdio:['ignore','pipe','pipe']});};
  return {dir,out,git,pack,commit(){git('add','-A');git('commit','-qm','x');return git('rev-parse','HEAD');},
    unpack:sha=>execFileSync('tar',['--extract','--gzip','--strip-components=1','--directory',out],{input:pack(sha)})};
}
test('attributes cannot take files out of the package or change them',t=>{
  const {dir,out,git,commit,unpack}=setup(t),long='deep/'+'folder-with-a-name/'.repeat(8)+'file \u00f1.txt';
  mkdirSync(join(dir,long,'..'),{recursive:true});mkdirSync(join(dir,'tests'));
  writeFileSync(join(dir,'.gitattributes'),'tests export-ignore\nid.txt export-subst\n');
  writeFileSync(join(dir,'tests/a.test.js'),'test\n');writeFileSync(join(dir,'id.txt'),'$Format:%H$\n');
  writeFileSync(join(dir,long),'long\n');writeFileSync(join(dir,'empty'),'');
  const data=Buffer.alloc(3<<20,'\0\n\x01x');writeFileSync(join(dir,'big.bin'),data);
  writeFileSync(join(dir,'run.sh'),'#!/bin/sh\n',{mode:0o755});symlinkSync('tests/a.test.js',join(dir,'link'));
  writeFileSync(join(dir,'.git/info/attributes'),'run.sh export-ignore\n');
  unpack(commit());
  const read=name=>readFileSync(join(out,name),'utf8');
  assert.deepEqual([read('tests/a.test.js'),read('id.txt'),read(long),read('empty')],['test\n','$Format:%H$\n','long\n','']);
  assert.ok(readFileSync(join(out,'big.bin')).equals(data));
  assert.equal(readlinkSync(join(out,'link')),'tests/a.test.js');
  assert.ok(statSync(join(out,'run.sh')).mode&0o100);assert.ok(!(statSync(join(out,'id.txt')).mode&0o100));
  assert.equal(git('ls-files').split('\n').length,8);
});
test('a submodule is an empty folder and an unsafe path stops the package',t=>{
  const {dir,out,git,commit,pack,unpack}=setup(t);
  writeFileSync(join(dir,'a'),'a\n');
  const first=commit();
  git('update-index','--add','--cacheinfo','160000,'+first+',module');git('commit','-qm','module');
  unpack(git('rev-parse','HEAD'));
  assert.ok(existsSync(join(out,'module')));
  const blob=git('rev-parse',first+':a'),tree=execFileSync('git',['-C',dir,'mktree'],{input:'100644 blob '+blob+'\t..\n',encoding:'utf8'}).trim();
  const bad=git('commit-tree',tree,'-m','bad');
  assert.throws(()=>pack(bad),error=>/Unsafe path/.test(error.stderr));
  assert.throws(()=>archiveCommand('x','--help'),/Invalid commit/);
});
