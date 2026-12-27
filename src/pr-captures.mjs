// Screenshots that go with the text of a pull request instead of into the repository.
// The agent leaves them in its checkout, you look at each one in the Privacy step, and
// the GitHub CLI uploads the accepted ones. See docs/documentation-images.md.
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {optimizeImage} from './clean-image.mjs';
import {clean} from './pr-model.mjs';
import {detect} from './privacy.mjs';

export const CAPTURES='.git/dispatcher-captures';
// For each update of a pull request.
export const MOST=2;
const NAME=/^[\w][\w. -]{0,79}\.(?:png|jpe?g|webp)$/i;
const folder=store=>join(store.dir,'captures');
const fileName=id=>{if(!/^[a-f0-9]{64}$/.test(id))throw Error('Invalid capture.');return id+'.webp';};
export const readCapture=(store,id)=>readFile(join(folder(store),fileName(id)));
export const dropCaptures=store=>rmSync(folder(store),{recursive:true,force:true});

// It becomes the alternative text of the image, so it stays one line without markup.
const captionOf=(text,name)=>clean(text).replace(/[[\]<>`\\]/g,' ').replace(/\s+/g,' ').trim().slice(0,200)||name.replace(/\.\w+$/,'').replace(/[-_.]+/g,' ');

// read(...command) runs a command in the checkout and returns its bytes. What the owner
// sees and what is uploaded is a copy on the host, encoded again in a container without
// network. A capture that cannot be used only gives a notice: it never stops the work.
export async function collectCaptures({read,store,encode=optimizeImage,notice=console.error}){
  let names;
  try{names=String(await read('sh','-c','if test -d '+CAPTURES+'; then find '+CAPTURES+' -maxdepth 1 -type f ! -name "*.txt" -size -40960k; fi'));}
  catch(error){notice('Captures were not read: '+clean(String(error.stderr||error.message)).trim().slice(-300));return [];}
  const all=names.split('\n').filter(Boolean).map(path=>path.slice(CAPTURES.length+1)).sort(),usable=all.filter(name=>NAME.test(name));
  if(usable.length<all.length)notice((all.length-usable.length)+' of the files for the pull request are not captures and are left out.');
  if(usable.length>MOST)notice('The agent left '+usable.length+' captures. Only the first '+MOST+' are used.');
  const found=[];
  for(const name of usable.slice(0,MOST)){
    try{
      const bytes=await read('cat',CAPTURES+'/'+name),id=createHash('sha256').update(bytes).digest('hex');
      if(found.some(item=>item.id===id))continue;
      const file=join(folder(store),fileName(id));
      if(!existsSync(file)){
        const image=await encode(bytes);
        mkdirSync(folder(store),{recursive:true,mode:0o700});
        writeFileSync(file,image,{mode:0o600});
      }
      const caption=String(await read('sh','-c','if test -f "$1"; then head -c 2000 "$1"; fi','sh',CAPTURES+'/'+name.replace(/\.\w+$/,'.txt')));
      found.push({id,name,caption:captionOf(caption,name)});
    }catch(error){notice('The capture '+name+' is left out. '+clean(error.message).slice(0,300));}
  }
  return found;
}

// How the Privacy step asks about one. The value of a finding is never shown, so a
// caption that has one is not repeated here.
const keyOf=({id})=>'capture-'+id;
export const captureFinding=item=>({key:keyOf(item),hash:'',type:'image',title:'Capture for the text of the pull request',path:item.name,capture:item.id,count:1,preview:'',
  allowable:false,published:false,context:detect(item.caption).length?undefined:item.caption});
// Rejected captures are left out. Everything else goes on without a turn of the agent.
export const wanted=(state,items)=>items.filter(item=>state.captureChoices?.[keyOf(item)]!=='left out');
export const accepted=(state,sha)=>state.captures?.sha===sha?state.captures.items.filter(item=>state.captureChoices?.[keyOf(item)]==='accepted'):[];
// Captions are published too, so they go through the same scan as the summary.
export const captionTexts=(state,sha)=>{
  const items=state.captures?.sha===sha?wanted(state,state.captures.items):[];
  return items.length?[{place:'Capture caption',scope:'github:pulls',text:items.map(item=>item.caption).join('\n')}]:[];
};
// For publishPr. The paths are relative, because GitHub CLI messages repeat them.
export const attachments=(store,items)=>items.length?{cwd:folder(store),args:items.flatMap(item=>['--attach','./'+fileName(item.id)+'#'+item.caption])}:undefined;
