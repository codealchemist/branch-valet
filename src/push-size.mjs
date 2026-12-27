// How much a push would send, and whether that is too much. Nothing here is a limit of
// Git: over 1 MiB it only sends the data in chunks. GitHub refuses files over 100 MB
// and pushes over 2 GB.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const exec=promisify(execFile);
export const NOTICE=1<<20,LIMIT=50e6,FILE_LIMIT=100<<20;
const SHOWN=3,PACK_BUFFER=128<<20;
export const megabytes=bytes=>(bytes/1e6).toFixed(1)+' MB';
const total=size=>(size.atLeast?'over ':'')+megabytes(size.bytes);
const named=files=>files.slice(0,SHOWN).map(({path,bytes})=>path+' '+megabytes(bytes)).join(', ');

// What Git would send for sha: every commit, file version and folder that is not
// published, also the files that a later commit deletes. files are the new ones with
// their full size, largest first. feed runs git with a text as its input.
export async function measure(feed,sha,published){
  const range=[sha,...published.map(id=>'^'+id)].join('\n')+'\n';
  const ids=await feed(['rev-list','--objects','--stdin'],range);
  const rows=ids?await feed(['cat-file','--batch-check=%(objecttype) %(objectsize) %(objectsize:disk) %(rest)'],ids):'';
  const files=[];
  let bytes=0;
  for(const row of rows.split('\n').filter(Boolean)){
    const [,type,size,disk,path]=/^(\S+) (\d+) (\d+) ?(.*)$/.exec(row)||[];
    if(!type)throw Error('Could not measure what this push would send.');
    bytes+=Number(disk);
    if(type==='blob')files.push({path,bytes:Number(size)});
  }
  files.sort((a,b)=>b.bytes-a.bytes);
  // New versions of a file are still stored whole here, but a push sends only what
  // changed in them. So a large sum is checked by building what Git would send.
  if(bytes<=NOTICE)return {bytes,files};
  try{
    const pack=await feed(['pack-objects','--revs','--stdout','--thin','--delta-base-offset','-q'],range,{encoding:'buffer',maxBuffer:PACK_BUFFER});
    return {bytes:pack.length,files};
  }catch(error){
    if(error.code!=='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')throw error;
    return {bytes:PACK_BUFFER,atLeast:true,files};
  }
}

export function checkSize(size){
  const huge=size.files.filter(file=>file.bytes>FILE_LIMIT);
  if(huge.length)throw Error('Push too large: GitHub does not accept files over 100 MB. Too large: '+named(huge)+'. Nothing was sent to GitHub.');
  if(size.bytes>LIMIT)throw Error('Push too large: '+total(size)+', and the limit is '+LIMIT/1e6+' MB. Largest new files: '+named(size.files)+
    '. A new commit that deletes them is not enough, because a push sends every commit. Nothing was sent to GitHub.');
}
// Only worth a line when it is more than usual.
export const sizeNote=size=>size?.bytes>NOTICE?'Push size '+total(size)+' · largest new files: '+named(size.files):'';

// Git before these versions sends 4 bytes instead of the whole push when it is over
// 1 MiB and the network library is curl 8.7.0 or 8.7.1, as in some versions of macOS.
// Apple's own git has the correction under an older number.
const FIXED={39:4,40:2,41:1,42:2,43:4,44:1};
export function cutsLargePushes(git,curl){
  const [,major,minor,patch]=/^git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(git)||[],library=/libcurl\/(8\.7\.[01])\b/.exec(curl)?.[1];
  if(!major||!library||/Apple Git/.test(git)||Number(major)!==2||Number(minor)>44)return '';
  if(Number(minor)>=39&&Number(patch||0)>=FIXED[minor])return '';
  return 'git 2.'+minor+'.'+(patch||0)+' with curl '+library+' cannot send a push over 1 MiB. Update git'+(process.platform==='darwin'?': brew upgrade git':' to 2.45 or later');
}
// Returns the warning, or nothing when git is fine or its version cannot be read.
export async function gitWarning(run=exec,platform=process.platform){
  try{
    const version=async file=>(await run(file,['--version'],{timeout:10000})).stdout;
    // Homebrew's git uses the library of macOS, not the one of Homebrew's curl.
    const [git,curl]=await Promise.all([version('git'),version(platform==='darwin'?'/usr/bin/curl':'curl')]);
    return cutsLargePushes(git,curl);
  }catch{return '';}
}

// Says how large a push was when GitHub answered it with an HTTP error, so that its size
// can be ruled out. Any other error stays as it is.
export async function refused(error,size,warning=gitWarning){
  const code=/(?:HTTP |returned error: )(\d{3})\b/.exec(error.stderr||'')?.[1];
  if(!code)return error;
  const known=size.bytes>NOTICE?await warning():'';
  return Object.assign(Error('GitHub refused the upload (HTTP '+code+'). The push was '+megabytes(size.bytes)+', within the limit of '+LIMIT/1e6+' MB.'+(known?' '+known+'.':'')+
    '\n'+error.stderr.trim(),{cause:error}));
}
