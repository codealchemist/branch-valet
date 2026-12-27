// Screenshots of a change in fixed screen sizes, in a folder of yours. They are never
// committed or published. The test browser sends raw pixels and the image files are
// written here, so no file that a container made is ever opened on this computer.
import {existsSync,mkdirSync,readFileSync,readdirSync,renameSync,rmSync,rmdirSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {crc32,deflateSync} from 'node:zlib';
import {gh} from './pr-github.mjs';

const config=JSON.parse(readFileSync(new URL('../tools/agent-sandbox/dispatcher.config.json',import.meta.url),'utf8')).captures;
export const SIZES=config.sizes;
const RECORD='.captures.json',DAY=86400000;
const root=()=>process.env.DISPATCH_CAPTURES_DIR||join(homedir(),'Pictures','BranchValet');
// What this module writes. Nothing else in the folder is ever deleted.
const OURS=/^[a-z0-9][a-z0-9-]* [a-z][a-z-]* \d+x\d+\.png(?:\.tmp)?$/;

function repoFolder(repo){
  const parts=repo.split('/');
  if(parts.length!==2||parts.some(part=>!/^[-\w.]+$/.test(part)||/^\.+$/.test(part)))throw Error('Invalid repository');
  return join(root(),...parts);
}
const folder=(repo,kind,number)=>{
  if(!/^\d+$/.test(number))throw Error('Invalid number');
  return join(repoFolder(repo),kind+' '+number);
};
const entries=dir=>{try{return readdirSync(dir);}catch(error){if(error.code==='ENOENT')return [];throw error;}};
// A damaged record counts as none, so its captures can still be replaced and deleted.
const record=dir=>{try{return JSON.parse(readFileSync(join(dir,RECORD),'utf8'));}catch{return null;}};
function write(file,data){
  writeFileSync(file+'.tmp',data,{mode:0o600});renameSync(file+'.tmp',file);
}
const saveRecord=(dir,value)=>write(join(dir,RECORD),JSON.stringify(value));

// Any bytes of the right length are valid colors, so there is nothing to parse.
export function png(rgb,width,height){
  const row=width*3;
  if(rgb.length!==row*height)throw Error('The test browser sent an image of the wrong size');
  const lines=Buffer.alloc((row+1)*height);
  for(let y=0;y<height;y++){
    const to=y*(row+1),from=y*row;
    lines[to]=y?2:0; // Each line as the difference with the one above.
    for(let x=0;x<row;x++)lines[to+1+x]=y?rgb[from+x]-rgb[from-row+x]:rgb[x];
  }
  const chunk=(type,data)=>{
    const out=Buffer.alloc(data.length+12);
    out.writeUInt32BE(data.length,0);out.write(type,4,'latin1');data.copy(out,8);
    out.writeUInt32BE(crc32(out.subarray(4,data.length+8)),data.length+8);
    return out;
  };
  const head=Buffer.alloc(13);
  head.writeUInt32BE(width,0);head.writeUInt32BE(height,4);head[8]=8;head[9]=2;
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n','latin1'),chunk('IHDR',head),chunk('IDAT',deflateSync(lines)),chunk('IEND',Buffer.alloc(0))]);
}

export function removeCaptures(dir){
  for(const name of entries(dir))
    if(OURS.test(name)||[RECORD,RECORD+'.tmp','.DS_Store'].includes(name))rmSync(join(dir,name),{force:true});
  // It stays when you keep files of your own in it.
  try{rmdirSync(dir);}catch(error){if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(error.code))throw error;}
}

// The captures of one update. The first one replaces those of the update before.
export function captureRun(repo,{issue,pr}){
  const dir=pr?folder(repo,'PR',pr):folder(repo,'Issue',issue),taken=new Map();
  return {
    // Before the browser starts to work on them.
    check(state){
      if(!/^[a-z0-9][a-z0-9-]{0,39}$/.test(state||''))throw Error('Name the state with lowercase letters, numbers and dashes, for example capture door-open');
      if(!taken.has(state)&&taken.size>=config.maxStates)throw Error('There are already '+config.maxStates+' captured states. Repeat one of these names to replace it: '+[...taken.keys()].join(', '));
    },
    // tree identifies the files that the browser showed.
    save(state,frames,tree=''){
      this.check(state);
      const files=frames.map(({name,width,height,rgb})=>[state+' '+name+' '+width+'x'+height+'.png',png(rgb,width,height)]);
      if(!taken.size)removeCaptures(dir);
      mkdirSync(dir,{recursive:true,mode:0o700});
      for(const [name,data] of files)write(join(dir,name),data);
      taken.set(state,tree);
      saveRecord(dir,{at:Date.now(),trees:[...taken.values()]});
      return files.map(([name])=>name);
    }
  };
}

// The update is on GitHub: the captures of an issue move to its PR, and the record says
// which commit they show, or none if the work changed after they were taken.
export function publishCaptures(repo,{issue,pr,sha,tree}){
  const dir=folder(repo,'PR',pr);
  if(issue){
    const from=folder(repo,'Issue',issue);
    if(record(from)){
      removeCaptures(dir);
      if(existsSync(dir)){ // Files of your own are in it.
        for(const name of entries(from))if(OURS.test(name)||name===RECORD)renameSync(join(from,name),join(dir,name));
        removeCaptures(from);
      }else renameSync(from,dir);
    }
  }
  const saved=record(dir);
  if(saved&&saved.sha===undefined)saveRecord(dir,{...saved,sha:saved.trees?.every(one=>one===tree)?sha:''});
}

// The captures to look at, or null. The consoles ask on every redraw, so a folder that
// cannot be read only hides the button.
export function capturesOf(repo,work){
  try{return latest(repo,work);}catch{return null;}
}
// Those of an issue are newer than those of its PR.
function latest(repo,{issue,pr,head}){
  for(const [kind,number] of [['Issue',issue],['PR',pr]]){
    if(!number)continue;
    const dir=folder(repo,kind,number),saved=record(dir);
    if(!saved)continue;
    const count=entries(dir).filter(name=>OURS.test(name)&&name.endsWith('.png')).length;
    if(!count)continue;
    const at=new Date(saved.at).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
    const note=saved.sha===undefined?'not published yet':saved.sha!==head?'the work changed after they were taken':'';
    return {dir,count,text:count+' capture'+(count===1?'':'s')+' of '+(kind==='PR'?'PR':'issue')+' #'+number+' · '+at+(note?' · '+note:'')};
  }
  return null;
}

// Deletes the captures of merged and closed work, and all that are older than some days.
export async function sweepCaptures(repo,{github=gh,now=Date.now()}={}){
  const old=dir=>{const saved=record(dir);return saved&&now-saved.at>config.keepDays*DAY;};
  const folders=path=>entries(path).filter(name=>!name.startsWith('.')).map(name=>join(path,name));
  const read=path=>{try{return folders(path);}catch(error){if(error.code==='ENOTDIR')return [];throw error;}};
  for(const dir of read(root()).flatMap(read).flatMap(read))if(/[/\\](?:PR|Issue) \d+$/.test(dir)&&old(dir))removeCaptures(dir);
  for(const name of entries(repoFolder(repo))){
    const [,kind,number]=/^(PR|Issue) (\d+)$/.exec(name)||[],dir=join(repoFolder(repo),name);
    if(!kind||!record(dir))continue;
    const {state}=JSON.parse(await github([kind==='PR'?'pr':'issue','view',number,'-R',repo,'--json','state']));
    if(['MERGED','CLOSED'].includes(state))removeCaptures(dir);
  }
}
// Now and every hour while a console is open. Returns a function that does it again,
// for example after a merge. What fails is tried again the next time.
export function keepCapturesClean(repo,{run=sweepCaptures}={}){
  let busy=null;
  const now=()=>busy||=Promise.resolve().then(()=>run(repo)).catch(()=>{}).finally(()=>{busy=null;});
  void now();
  setInterval(now,3600000).unref();
  return now;
}
