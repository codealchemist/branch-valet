import {createHash} from 'node:crypto';
import {execFile,spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';

const exec=promisify(execFile);
const safeText=text=>text.replace(/[\p{Cc}\p{Cf}]/gu,ch=>ch==='\n'?'\n':'?');
export function parsePublication(raw){
  const r=JSON.parse(raw);
  if(!r||!['comment','update'].includes(r.kind)||typeof r.commit!=='string'||!/^[a-f0-9]{40}$/.test(r.commit)||
     typeof r.comment!=='string'||!r.comment.trim()||Buffer.byteLength(r.comment)>30000||safeText(r.comment)!==r.comment)
    throw Error('Expected kind (comment or update), full commit SHA and a plain Markdown comment up to 30 KB.');
  return {kind:r.kind,commit:r.commit,comment:r.comment};
}

const readRequest=`
const fs=require('node:fs'), c=fs.constants;
const fd=fs.openSync(process.argv[1],c.O_RDONLY|c.O_NOFOLLOW|c.O_NONBLOCK);
if(!fs.fstatSync(fd).isFile())throw Error('Expected a regular request file');
const b=Buffer.alloc(65537), n=fs.readSync(fd,b);
if(n===b.length)throw Error('Publication request too large');
process.stdout.write(b.subarray(0,n));
`;
export async function readPublication(container,lease){
  const path='/tmp/dispatcher-publish-'+lease+'.json';
  try{return parsePublication((await exec('docker',['exec',container,'node','-e',readRequest,path],{maxBuffer:70000})).stdout);}
  catch(e){if(e.stderr?.includes('ENOENT'))throw Error('No publication request yet. Ask the agent to prepare one.');throw e;}
}

// Only the host repository speaks to GitHub. Import objects, never sandbox Git config or hooks.
export async function withPublicationCommit({container,dir,repo,branch,expected,sha},use){
  const bare=await mkdtemp(join(tmpdir(),'discussion-publish-'));
  const url='https://github.com/'+repo+'.git';
  const args=['-C',bare,'-c','core.hooksPath=/dev/null','-c','credential.helper=','-c','credential.helper=!gh auth git-credential'];
  const git=async(...cmd)=>(await exec('git',[...args,...cmd],{maxBuffer:8<<20})).stdout;
  try{
    await git('init','--bare');
    await git('fetch','--depth=1','--no-tags',url,'refs/heads/'+branch);
    if((await git('rev-parse','FETCH_HEAD')).trim()!==expected)throw Error('PR head changed. Reopen the discussion.');
    const source=spawn('docker',['exec','-i','-w',dir,container,'git','pack-objects','--stdout','--revs'],{stdio:['pipe','pipe','ignore']});
    const sink=spawn('git',[...args,'index-pack','--stdin','--fix-thin'],{stdio:['pipe','ignore','ignore']});
    const closed=child=>new Promise((resolve,reject)=>{
      child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error('Could not import the publication commit.')));
    });
    source.stdin.on('error',()=>{});source.stdin.end(sha+'\n^'+expected+'\n');
    try{await Promise.all([closed(source),closed(sink),pipeline(source.stdout,sink.stdin)]);}
    finally{source.kill();sink.kill();}
    await git('merge-base','--is-ancestor',expected,sha);
    const files=(await git('diff','--no-ext-diff','--no-textconv','--name-status',expected,sha)).trimEnd();
    return await use(files,()=>git('push','--force-with-lease=refs/heads/'+branch+':'+expected,url,sha+':refs/heads/'+branch));
  }finally{await rm(bare,{recursive:true,force:true});}
}

export async function terminalAnswer(question){
  const ui=createInterface({input:process.stdin,output:process.stdout});
  const cancel=new AbortController();
  const stop=()=>cancel.abort();
  ui.once('SIGINT',stop);
  ui.once('close',stop);
  try{return await ui.question(question,{signal:cancel.signal});}
  catch(error){if(cancel.signal.aborted)return '';throw error;}
  finally{ui.close();}
}

export async function confirmPublication({repo,number,branch,request,files}){
  if(!process.stdin.isTTY||!process.stdout.isTTY)return false;
  console.log('\nDispatcher publication confirmation\n'+safeText(repo+' PR #'+number+' · '+branch)+'\nCommit '+request.commit);
  if(request.kind==='update')console.log('Files\n'+safeText(files||'(no file differences)'));
  console.log('\nExact PR comment\n'+request.comment+'\n');
  return (await terminalAnswer('Type publish to '+(request.kind==='update'?'push this commit and post':'post this comment')+
    ', or press Enter to cancel: '))==='publish';
}

export async function publishDiscussion({request,repo,number,branch,expected,lease,state,save,guard,prepare,check,confirm=confirmPublication,post}){
  const id=createHash('sha256').update(JSON.stringify([lease,request])).digest('hex');
  if(state.discussionPublication?.id===id&&state.discussionPublication.posted)throw Error('This request has already been published.');
  await guard();
  const retry=state.discussionPublication?.id===id&&state.discussionPublication.pushed;
  const send=async(files,push)=>{
    if(!await confirm({request:{...request,kind:push?'update':'comment'},repo,number,branch,files}))return {published:false,message:'Publication cancelled.'};
    await guard();
    if(push){
      await push();
      state.discussionPublication={id,pushed:true,sha:request.commit};save();
    }
    await post(request.comment);
    state.discussionPublication={id,pushed:!!push||!!retry,posted:true,sha:request.commit};save();
    return {published:true,message:'Published to '+repo+' PR #'+number+'.'};
  };
  if(request.kind==='comment'||retry){
    if(request.commit!==expected)throw Error('Comment targets a different PR head.');
    return send();
  }
  if(request.commit===expected)throw Error('Use a comment-only request for the current PR head.');
  return prepare(async(files,push)=>{await check();return send(files,push);});
}
