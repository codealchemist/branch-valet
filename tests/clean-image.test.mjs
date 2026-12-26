import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {cleanArgs,cleanImage,imageSource,isImage} from '../src/clean-image.mjs';

const state=mkdtempSync(join(tmpdir(),'clean-image-'));
process.env.DISPATCH_STATE_DIR=state;
test.after(()=>rmSync(state,{recursive:true,force:true}));
const hasPillow=spawnSync('python3',['-c','import PIL']).status===0;
// Stands in for docker run: the same script, in the Python of this computer.
function local(calls=[]){
  return (file,args,{encoding})=>{
    calls.push(args);
    if(args[0]!=='run')return Promise.resolve({stdout:''});
    const command=args.slice(args.indexOf('25')+1);
    let input;
    const done=new Promise((resolve,reject)=>setImmediate(()=>{
      const result=spawnSync(command[0],command.slice(1),{input});
      if(result.status)reject(Object.assign(Error('failed'),{code:result.status,stderr:result.stderr}));
      else resolve({stdout:encoding==='utf8'?String(result.stdout):result.stdout});
    }));
    done.child={stdin:{on(){},end(data){input=data;}}};
    return done;
  };
}
const make=code=>spawnSync('python3',['-c','import sys,io\nfrom PIL import Image\nout=io.BytesIO()\n'+code+'\nsys.stdout.buffer.write(out.getvalue())']).stdout;

test('the container has no network, files or credentials, and leaves nothing behind',async()=>{
  const calls=[];
  await assert.rejects(cleanImage(Buffer.from('x'),{run:async(file,args)=>{calls.push(args);throw Object.assign(Error('x'),{code:1,stderr:'bad \x1b[31mfile'});}}),/could not be read as an image \(bad .*file\)/);
  const line=calls[0].join(' ');
  for(const part of ['--network none','--read-only','--cap-drop ALL','--pull=never','no-new-privileges','--label io.branch-valet.lease=image-'])assert.ok(line.includes(part),part);
  assert.doesNotMatch(line,/--mount|--volume| -v |--privileged/);
  assert.deepEqual(calls[1].slice(0,2),['rm','-f']);
  assert.deepEqual(readdirSync(join(state,'leases')),[]);
  assert.ok(cleanArgs('n',[],['true']).includes('--rm'));
});
test('an image comes back as a plain PNG, with what the picture alone does not say',{skip:!hasPillow&&'needs Pillow'},async()=>{
  const photo=make('i=Image.new("RGB",(40,20),"red")\ne=Image.Exif()\ne.get_ifd(0x8825)[1]="S"\ne[0x8825]={1:"S",2:(34.0,36.0,0.0)}\ni.save(out,"JPEG",exif=e,comment=b"\\x1b]1337;SECRET")');
  const clean=await cleanImage(photo,{run:local()});
  assert.deepEqual(clean.size,{width:40,height:20});
  assert.match(clean.note,/WHERE IT WAS TAKEN/);
  assert.equal(clean.png.includes('SECRET'),false);
  const moving=make('a=Image.new("RGB",(8,8),"red")\nb=Image.new("RGB",(8,8),"blue")\na.save(out,"GIF",save_all=True,append_images=[b])');
  assert.match((await cleanImage(moving,{run:local()})).note,/first of 2 frames/);
  await assert.rejects(cleanImage(Buffer.from('<svg/>'),{run:local()}),/could not be read as an image/);
});
test('what the viewer draws without an image protocol also comes from the container',async()=>{
  const calls=[],source=imageSource('x',[],{run:local(calls)});
  await assert.rejects(source.blocks('a',Buffer.from('png'),{columns:20,rows:5}));
  assert.match(calls[0].join(' '),/--network none.*-e COLUMNS=20 -e LINES=8.*image-preview --color/);
});
test('the viewer gets the names and only cleaned images',{skip:!hasPillow&&'needs Pillow'},async()=>{
  const bytes=make('Image.new("RGB",(4,4)).save(out,"BMP")');
  const source=imageSource('Changed image',[{name:'before · a\x1b.bmp',load:()=>bytes},{name:'after',load:()=>bytes}],{start:1,run:local()});
  const names=await source.list();
  assert.equal(names.length,2);assert.doesNotMatch(names[0],/\x1b/);
  assert.equal((await source.read(names[0])).png.toString('latin1',1,4),'PNG');
});
test('SVG files are text, not images',()=>assert.deepEqual(['a.PNG','b.webp','c.svg'].map(isImage),[true,true,false]));
