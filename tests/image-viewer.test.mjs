import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {imageProtocol,pngSize,fitCells,encodeImage,listPreviews,readPreview,previewDir,viewImages,handleShortcuts} from '../src/image-viewer.mjs';

function png(width,height,extra=0){
  const buffer=Buffer.alloc(33+extra);
  Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).copy(buffer);
  buffer.writeUInt32BE(13,8);buffer.write('IHDR',12,'latin1');
  buffer.writeUInt32BE(width,16);buffer.writeUInt32BE(height,20);
  return buffer;
}

test('protocol detection prefers explicit choice, then falls back to blocks inside multiplexers',()=>{
  assert.equal(imageProtocol({TERM_PROGRAM:'iTerm.app'}),'iterm');
  assert.equal(imageProtocol({TERM_PROGRAM:'WezTerm'}),'iterm');
  assert.equal(imageProtocol({TERM:'xterm-kitty'}),'kitty');
  assert.equal(imageProtocol({TERM_PROGRAM:'ghostty'}),'kitty');
  assert.equal(imageProtocol({TERM_PROGRAM:'iTerm.app',TMUX:'/tmp/tmux'}),'blocks');
  assert.equal(imageProtocol({TERM_PROGRAM:'Apple_Terminal'}),'blocks');
  assert.equal(imageProtocol({TERM_PROGRAM:'Apple_Terminal',DISPATCH_IMAGE_PROTOCOL:'iTerm'}),'iterm');
});

test('PNG headers are validated before display',()=>{
  assert.deepEqual(pngSize(png(640,480)),{width:640,height:480});
  assert.throws(()=>pngSize(Buffer.from('GIF89a not a png at all....')),/Not a PNG/);
  assert.throws(()=>pngSize(png(0,10)),/dimensions/);
});

test('images fit inside the terminal box with roughly square pixels',()=>{
  assert.deepEqual(fitCells({width:1000,height:1000},80,20),{columns:40,rows:20});
  assert.deepEqual(fitCells({width:2000,height:500},80,20),{columns:80,rows:10});
});

test('iTerm2 and Kitty sequences carry the whole base64 image',()=>{
  const image=png(100,100,9000);
  const iterm=encodeImage(image,'iterm',{columns:80,rows:20});
  assert.match(iterm,/^\x1b\]1337;File=inline=1;size=9033;width=80;height=20;preserveAspectRatio=1:/);
  assert.ok(iterm.endsWith(image.toString('base64')+'\x07'));
  const kitty=encodeImage(image,'kitty',{columns:80,rows:20});
  const chunks=[...kitty.matchAll(/\x1b_G([^;]*);([^\x1b]*)\x1b\\/g)];
  assert.ok(chunks.length>1);
  assert.match(chunks[0][1],/^a=T,f=100,q=2,c=40,m=1$/);
  assert.equal(chunks.at(-1)[1],'m=0');
  assert.equal(chunks.map(chunk=>chunk[2]).join(''),image.toString('base64'));
});

test('only well-formed preview names are listed or read, scoped to the lease',async()=>{
  const calls=[];
  const run=async(args)=>{calls.push(args);return args.includes('cat')?png(4,2):
    '20-b.png\n3-a.png\n../../etc/passwd\nnote.txt\n5-$(x).png\n';};
  assert.deepEqual(await listPreviews('box','lease-1',run),['3-a.png','20-b.png']);
  assert.equal(calls[0].at(-1),'/tmp/dispatcher-previews/lease-1');
  assert.equal(previewDir('../x y'),'/tmp/dispatcher-previews/xy');
  assert.deepEqual((await readPreview('box','lease-1','3-a.png',run)).size,{width:4,height:2});
  await assert.rejects(readPreview('box','lease-1','../secret.png',run),/Invalid/);
});

function fakeInput(){
  const input=new EventEmitter();
  input.isRaw=false;input.modes=[];
  input.setRawMode=mode=>{input.modes.push(mode);input.isRaw=mode;};
  input.resume=()=>{};input.pause=()=>{};
  return input;
}

test('viewer opens on the newest image, browses, and restores the terminal',async()=>{
  const input=fakeInput(),writes=[];
  const output={columns:100,rows:30,write:text=>writes.push(text)};
  const run=async args=>args.includes('cat')?png(10,10):'1-old.png\n2-new.png\n';
  const done=viewImages({container:'box',lease:'l',run,input,output,env:{TERM_PROGRAM:'iTerm.app'}});
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.match(writes.join(''),/2\/2 · 2-new\.png · 10×10/);
  input.emit('data','\x1b[D');
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.match(writes.at(-1),/1\/2 · 1-old\.png/);
  input.emit('data','\x1b');
  await done;
  assert.ok(writes[0].startsWith('\x1b[?1049h'));
  assert.ok(writes.at(-1).endsWith('\x1b[?1049l'));
  assert.deepEqual(input.modes,[true,false]);
});

test('viewer explains how to share when nothing has been shared',async()=>{
  const input=fakeInput(),writes=[];
  const done=viewImages({container:'box',lease:'l',run:async()=>'',input,output:{write:text=>writes.push(text)},env:{}});
  await new Promise(resolve=>setTimeout(resolve,10));
  input.emit('data','q');
  await done;
  assert.match(writes.join(''),/image-preview --share FILE/);
});

test('shortcut commands are routed one at a time and always return the terminal',async()=>{
  const commands=new PassThrough(),acks=new PassThrough(),seen=[];
  const task={stdio:[null,null,null,commands,acks]};
  let release;
  const wait=handleShortcuts(task,{
    images:()=>new Promise(resolve=>{seen.push('images');release=resolve;}),
    publish:async()=>{seen.push('publish');throw Error('stopped');}
  });
  const errors=[],original=console.error;console.error=message=>errors.push(message);
  commands.write('images\npub');commands.write('lish\nunknown\n');
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.deepEqual(seen,['images']);
  release();
  await wait();
  console.error=original;
  assert.deepEqual(seen,['images','publish']);
  assert.deepEqual(errors,['stopped']);
  // Node 26 reads one chunk at a time.
  assert.equal(Buffer.concat(await acks.end().toArray()).toString(),'111');
});
