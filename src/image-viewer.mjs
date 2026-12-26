// Full-screen viewer for images an agent shares with `image-preview --share`.
// The agent writes normalized PNGs inside its container; the host copies them
// out with docker exec and draws them with the terminal's own image protocol.
import fs from 'node:fs';
import tty from 'node:tty';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const NAME=/^\d{1,16}-[A-Za-z0-9_-]{1,48}\.png$/;
const MAX_BYTES=40*1024*1024;
const KITTY_CHUNK=4096;

// A lease id made safe for a path segment inside the agent container.
export const leaseSlug=lease=>String(lease||'').replace(/[^A-Za-z0-9_-]/g,'').slice(0,64)||'default';
export const previewDir=lease=>'/tmp/dispatcher-previews/'+leaseSlug(lease);

// iterm: iTerm2 inline images (also WezTerm, VS Code). kitty: Kitty graphics
// (also Ghostty). blocks: truecolor half blocks rendered in the container.
export function imageProtocol(env=process.env){
  const forced=String(env.DISPATCH_IMAGE_PROTOCOL||'').toLowerCase();
  if(['iterm','kitty','blocks'].includes(forced))return forced;
  if(env.TMUX||/^screen/.test(env.TERM||''))return 'blocks';
  if(['iTerm.app','WezTerm','vscode'].includes(env.TERM_PROGRAM))return 'iterm';
  if(env.KITTY_WINDOW_ID||env.TERM==='xterm-kitty'||env.TERM_PROGRAM==='ghostty')return 'kitty';
  return 'blocks';
}

export function pngSize(buffer){
  const signature=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
  if(buffer.length<24||!buffer.subarray(0,8).equals(signature)||buffer.toString('latin1',12,16)!=='IHDR')
    throw Error('Not a PNG image');
  const width=buffer.readUInt32BE(16),height=buffer.readUInt32BE(20);
  if(!width||!height)throw Error('Invalid PNG dimensions');
  return {width,height};
}

// Terminal cells are roughly twice as tall as they are wide.
export function fitCells({width,height},columns,rows){
  const cols=Math.max(1,Math.min(columns,Math.floor(rows*2*width/height)));
  return {columns:cols,rows:Math.max(1,Math.min(rows,Math.ceil(cols*height/width/2)))};
}

export function encodeImage(png,protocol,box){
  const data=png.toString('base64');
  if(protocol==='iterm')
    return '\x1b]1337;File=inline=1;size='+png.length+';width='+box.columns+';height='+box.rows+';preserveAspectRatio=1:'+data+'\x07';
  if(protocol==='kitty'){
    const fit=fitCells(pngSize(png),box.columns,box.rows),parts=[];
    for(let i=0;i<data.length;i+=KITTY_CHUNK){
      const more=i+KITTY_CHUNK<data.length?1:0;
      parts.push('\x1b_G'+(i?'':'a=T,f=100,q=2,c='+fit.columns+',')+'m='+more+';'+data.slice(i,i+KITTY_CHUNK)+'\x1b\\');
    }
    return parts.join('');
  }
  throw Error('Unsupported image protocol '+protocol);
}

export function docker(args,{encoding='buffer'}={}){
  return new Promise((resolve,reject)=>execFile('docker',args,{encoding,maxBuffer:MAX_BYTES,timeout:30000},
    (error,stdout,stderr)=>error?reject(Error(String(stderr||error.message).trim().slice(-500))):resolve(stdout)));
}

export async function listPreviews(container,lease,run=docker){
  const out=await run(['exec',container,'sh','-c','ls -1 -- "$1" 2>/dev/null || true','list',previewDir(lease)],{encoding:'utf8'});
  return String(out).split('\n').filter(name=>NAME.test(name)).sort((a,b)=>parseInt(a)-parseInt(b)||a.localeCompare(b));
}

export async function readPreview(container,lease,name,run=docker){
  if(!NAME.test(name))throw Error('Invalid preview name');
  const png=await run(['exec',container,'cat','--',previewDir(lease)+'/'+name]);
  if(png.length>MAX_BYTES)throw Error('Image is too large to display');
  return {png,size:pngSize(png)};
}

export function clearPreviews(container,lease,run=docker){
  return run(['exec',container,'rm','-rf','--',previewDir(lease)],{encoding:'utf8'}).catch(()=>{});
}

function terminalOutput(){
  try{return new tty.WriteStream(fs.openSync('/dev/tty','w'));}
  catch{return process.stdout;}
}

// The images that an agent shared in a discussion.
const sharedImages=({container,lease,run})=>({
  title:'Shared images',empty:'No shared images yet. Ask the agent to run image-preview --share FILE.',
  list:()=>listPreviews(container,lease,run),
  read:name=>readPreview(container,lease,name,run),
  blocks:async(name,png,box)=>String(await run(['exec','-e','COLUMNS='+box.columns,'-e','LINES='+(box.rows+3),container,
    'image-preview','--color','--',previewDir(lease)+'/'+name],{encoding:'utf8'}))
});

// source: {title, empty, start, list(), read(name), blocks(name, png, box)}. read() returns
// {png, size, note}. Only a PNG that a container of ours wrote may get here.
// Shows the images until the user presses Esc, q, Enter or Ctrl+\.
export async function viewImages({container,lease,run=docker,source=sharedImages({container,lease,run}),input=process.stdin,output=terminalOutput(),env=process.env}){
  const protocol=imageProtocol(env),cache=new Map(),rendered=new Map();
  let names=[],index=0,closing=false,drawing=Promise.resolve();
  const size=()=>({columns:output.columns||80,rows:output.rows||24});
  const load=async()=>{
    names=await source.list();
    index=Math.min(source.start??Infinity,Math.max(0,names.length-1));
  };
  const draw=async()=>{
    const {columns,rows}=size(),name=names[index];
    let body='',status='';
    if(!name)body='\r\n '+source.empty;
    else try{
      if(!cache.has(name))cache.set(name,await source.read(name));
      const {png,size:pixels,note}=cache.get(name);
      status=(index+1)+'/'+names.length+' · '+name+' · '+pixels.width+'×'+pixels.height+(note?' · '+note:'');
      const box={columns,rows:Math.max(1,rows-3)},id=name+' '+box.columns+'x'+box.rows;
      // Browsing back to an image at the same size reuses its rendering.
      if(!rendered.has(id))rendered.set(id,protocol==='blocks'?
        (await source.blocks(name,png,box)).replace(/\r?\n/g,'\r\n'):
        encodeImage(png,protocol,box));
      body=rendered.get(id);
    }catch(error){status=(index+1)+'/'+names.length+' · '+name;body='\r\n Cannot display this image: '+error.message.replace(/[\p{Cc}\p{Cf}]/gu,' ');}
    if(closing)return;
    output.write((protocol==='kitty'?'\x1b_Ga=d,q=2\x1b\\':'')+'\x1b[H\x1b[2J\x1b[1m '+source.title+'\x1b[0m  '+status.slice(0,Math.max(0,columns-source.title.length-4))+
      '\x1b[2;1H'+body+'\x1b['+size().rows+';1H\x1b[2m ←/→ browse · r reload · Esc return\x1b[0m');
  };
  const redraw=()=>{drawing=drawing.then(draw);return drawing;};
  output.write('\x1b[?1049h\x1b[?25l');
  const wasRaw=input.isRaw;
  input.setRawMode?.(true);
  input.resume();
  try{
    await load().catch(()=>{});
    await redraw();
    await new Promise(resolve=>{
      const onKey=chunk=>{
        const key=String(chunk);
        if(['\x1b','q','\r','\x1c','\x03','\x1b[92;5u'].includes(key)){input.off('data',onKey);closing=true;return resolve();}
        if((key==='\x1b[D'||key==='h')&&index>0){index--;redraw();}
        else if((key==='\x1b[C'||key==='l')&&index<names.length-1){index++;redraw();}
        else if(key==='r'){cache.clear();rendered.clear();load().catch(()=>{}).then(redraw);}
      };
      input.on('data',onKey);
    });
    await drawing.catch(()=>{});
  }finally{
    input.setRawMode?.(!!wasRaw);
    input.pause();
    output.write((protocol==='kitty'?'\x1b_Ga=d,q=2\x1b\\':'')+'\x1b[2J\x1b[?25h\x1b[?1049l');
    if(output!==process.stdout)output.destroy?.();
  }
}

// Routes discussion-terminal.py shortcut commands from fd 3 and returns the
// terminal through fd 4 once each handler finishes.
export function handleShortcuts(task,handlers){
  let buffer='',queue=Promise.resolve();
  task.stdio[4].on('error',()=>{});
  task.stdio[3].setEncoding('utf8');
  task.stdio[3].on('data',chunk=>{
    buffer+=chunk;
    let end;
    while((end=buffer.indexOf('\n'))>=0){
      const command=buffer.slice(0,end).trim();
      buffer=buffer.slice(end+1);
      queue=queue.then(()=>handlers[command]?.()).catch(error=>console.error(error.message)).finally(()=>{
        if(task.stdio[4].writable)task.stdio[4].write('1');
      });
    }
  });
  return ()=>queue;
}

// Wraps an interactive docker command so Ctrl+\ opens the image viewer.
export function terminalArgs(command){
  return [fileURLToPath(new URL('./discussion-terminal.py',import.meta.url)),'docker',...command];
}
