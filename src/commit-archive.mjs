// Writes one commit of a private bare repository as project/… in a gzipped tar, for
// the containers that run its tests. Every file is read by its ID from git ls-tree.
// git archive is not used, because a .gitattributes file in the commit can leave files
// out of it (export-ignore) or change them (export-subst), and the tests have to see
// what a push publishes. Runs as a program, so it can be piped into docker run.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {realpathSync} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {createGzip} from 'node:zlib';

const file=fileURLToPath(import.meta.url),SHA=/^[a-f0-9]{40}$/;
// The command that writes the archive to its output.
export function archiveCommand(bare,sha){
  if(!SHA.test(sha))throw Error('Invalid commit.');
  return [process.execPath,[file,bare,sha]];
}

function header(name,mode,size,type,link=''){
  const block=Buffer.alloc(512),number=(value,at,length)=>block.write(value.toString(8).padStart(length-1,'0'),at);
  // A name that does not fit comes whole in the record before it.
  block.write(name.slice(0,100),0,100,'latin1');
  number(mode,100,8);number(0,108,8);number(0,116,8);number(size,124,12);number(0,136,12);
  block.write('        ',148);block.write(type,156);block.write(link.slice(0,100),157,100,'latin1');
  block.write('ustar\x0000',257);
  block.write(block.reduce((sum,byte)=>sum+byte,0).toString(8).padStart(6,'0')+'\0 ',148);
  return block;
}
const padding=size=>Buffer.alloc((512-size%512)%512);
// path and link are latin1 strings, so that every byte of a file name survives.
function entry(path,mode,size,type,link=''){
  const long=[['path',path],['linkpath',link]].filter(([,value])=>value.length>100||/[^\x20-\x7e]/.test(value)).map(([key,value])=>{
    let length=key.length+value.length+3;
    while(String(length).length+key.length+value.length+3!==length)length=String(length).length+key.length+value.length+3;
    return length+' '+key+'='+value+'\n';
  }).join('');
  const own=header(path,mode,size,type,link);
  return long?Buffer.concat([header('pax',0o644,long.length,'x'),Buffer.from(long,'latin1'),padding(long.length),own]):own;
}

function git(bare,args,stdin='ignore'){
  const child=spawn('git',['--git-dir='+bare,'--no-replace-objects','-c','core.hooksPath=/dev/null',...args],
    {stdio:[stdin,'pipe','inherit'],env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}});
  const ended=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error('git '+args[0]+' exited '+code)));});
  ended.catch(()=>{});
  return {child,ended};
}
// Reads the files one after the other, so a large project never has to fit in memory.
export async function* archive(bare,sha){
  if(!SHA.test(sha))throw Error('Invalid commit.');
  const list=git(bare,['ls-tree','-r','-z','--full-tree',sha]),chunks=[];
  for await(const chunk of list.child.stdout)chunks.push(chunk);
  await list.ended;
  const files=Buffer.concat(chunks).toString('latin1').split('\0').filter(Boolean).map(line=>{
    const [,mode,type,id,path]=/^(\d{6}) (\w+) ([a-f0-9]+)\t([\s\S]+)$/.exec(line)||[];
    if(!path||path.split('/').some(part=>['','.','..'].includes(part)||part.toLowerCase()==='.git'))throw Error('Unsafe path in the commit: '+JSON.stringify(path||line));
    return {mode,type,id,path:'project/'+path};
  });
  const read=git(bare,['cat-file','--batch'],'pipe'),output=read.child.stdout[Symbol.asyncIterator]();
  read.child.stdin.on('error',()=>{});
  let rest=Buffer.alloc(0);
  const more=async()=>{const {value,done}=await output.next();if(done)throw Error('Git ended before the last file.');return value;};
  yield entry('project/',0o755,0,'5');
  try{
    for(const {mode,type,id,path} of files){
      // A submodule is an empty folder, as in a clone without submodules.
      if(type==='commit'){yield entry(path+'/',0o755,0,'5');continue;}
      if(!read.child.stdin.write(id+'\n'))await once(read.child.stdin,'drain');
      while(!rest.includes(10))rest=Buffer.concat([rest,await more()]);
      const end=rest.indexOf(10),[found,kind,length]=rest.toString('latin1',0,end).split(' '),size=Number(length);
      if(found!==id||kind!=='blob'||!Number.isInteger(size))throw Error('Could not read '+JSON.stringify(path)+' of the commit.');
      rest=rest.subarray(end+1);
      if(mode==='120000'){
        while(rest.length<size+1)rest=Buffer.concat([rest,await more()]);
        yield entry(path,0o777,0,'2',rest.toString('latin1',0,size));
      }else{
        yield entry(path,mode==='100755'?0o755:0o644,size,'0');
        let left=size;
        while(left>rest.length){if(rest.length)yield rest;left-=rest.length;rest=await more();}
        if(left)yield rest.subarray(0,left);
        rest=rest.subarray(left);
        yield padding(size);
        if(!rest.length)rest=await more();
        rest=rest.subarray(1);
        continue;
      }
      rest=rest.subarray(size+1);
    }
    read.child.stdin.end();
    await read.ended;
  }finally{read.child.kill();}
  yield Buffer.alloc(1024);
}

if(process.argv[1]&&realpathSync(process.argv[1])===file){
  const [bare,sha]=process.argv.slice(2);
  pipeline(Readable.from(archive(bare,sha),{objectMode:false}),createGzip(),process.stdout).catch(error=>{console.error(error.message);process.exitCode=1;});
}
