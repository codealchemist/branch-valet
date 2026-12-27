// Finds documentation images that take much more space than they need. A screenshot of
// a 3D scene is several times smaller as WebP, and a push publishes every version that
// was ever committed. The tool image-optimize of the agent image does the measuring.
// See docs/documentation-images.md.
import {posix} from 'node:path';
import {CAPTURES as FOLDER,MOST} from './pr-captures.mjs';
import {clean} from './pr-model.mjs';

const IMAGE=/\.(?:png|jpe?g|webp|bmp|tiff?)$/i;
const DOCS=/(?:^|\/)(?:docs?|documentation|captures|screenshots)\//i;
// What the app itself loads has its own format and name, such as an icon.
const APP=/(?:^|\/)(?:public|static|src|app|dist|tests?|__tests__|fixtures)\//i;
const LIMIT=40;

// Images that a Markdown file shows, as paths in the repository.
export function linkedImages(file,text){
  const links=[...text.matchAll(/!\[[^\]]*\]\(\s*<?([^\s)>]+)|<img\b[^>]*?\ssrc=["']([^"']+)["']/gi)].map(match=>match[1]||match[2]);
  return links.filter(link=>!/^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(link)).map(link=>{
    let path=link.replace(/[?#].*$/,'');
    try{path=decodeURIComponent(path);}catch{}
    return path.startsWith('/')?path.slice(1):posix.normalize(posix.join(posix.dirname(file),path));
  }).filter(path=>IMAGE.test(path));
}
export const isDocImage=(path,linked=new Set())=>{
  if(!IMAGE.test(path))return false;
  const docs=DOCS.exec(path);
  // public/screenshots/ belongs to the app, docs/app/ to the documentation.
  return !APP.test(docs?path.slice(0,docs.index+1):path)&&Boolean(docs||linked.has(path));
};

// The images of a pull request go with its text, see pr-captures.mjs. One in these
// folders is only for the repository when a document elsewhere shows it.
const CAPTURES=/^(.*?(?:^|\/)(?:captures|screenshots)\/)/i;

// The documentation images of every commit that GitHub does not have. published: the
// commits it has. captures: new ones that belong to the text of the pull request.
export async function documentImages({git,sha,published}){
  const list=(await git('log','--raw','-z','--no-renames','--no-abbrev','--no-ext-diff','--no-textconv','--diff-filter=AM','--format=',sha,...published.filter(Boolean).map(commit=>'^'+commit),'--')).split('\0');
  const changed=[],documents=new Set();
  for(let i=0;i+1<list.length;i++){
    const change=/^\s*:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) ([AM])$/.exec(list[i]);
    if(!change)continue;
    const path=list[++i];
    if(!change[1].startsWith('100'))continue;
    if(/\.(?:md|markdown)$/i.test(path))documents.add(path);
    else if(IMAGE.test(path))changed.push({path,blob:change[2],added:change[3]==='A'});
  }
  if(!changed.length)return {images:[],captures:[]};
  const show=file=>git('cat-file','blob',sha+':'+file).catch(()=>''),linked=new Map();
  for(const file of [...documents].slice(0,LIMIT))for(const path of linkedImages(file,await show(file)))linked.set(path,[...(linked.get(path)||[]),file]);
  const known=new Set(linked.keys()),docs=changed.filter(({path})=>isDocImage(path,known));
  const stray=path=>{
    const [,folder]=CAPTURES.exec(path)||[];
    return folder&&docs.some(item=>item.path===path&&item.added)&&!(linked.get(path)||[]).some(file=>!file.startsWith(folder));
  };
  const captures=[...new Set(docs.map(({path})=>path))].filter(stray);
  // The same file can be in more than one place, and only one of them for the docs.
  const images=new Map(docs.filter(({path})=>!captures.includes(path)).map(({path,blob})=>[blob+path,{path,blob}]));
  return {images:[...images.values()],captures};
}
// Returns [{path, size, optimized, current}] for the ones that are too heavy, where
// current says whether the last commit still has that version.
export async function heavyImages({git,measure,sha,images}){
  const blobs=[...new Set(images.map(({blob})=>blob))].slice(0,LIMIT);
  if(!blobs.length)return [];
  const heavy=(await measure(blobs)).split('\n').filter(Boolean).map(line=>JSON.parse(line));
  const found=heavy.flatMap(({blob,size,optimized})=>images.filter(item=>item.blob===blob).map(({path})=>({path,blob,size,optimized})));
  return Promise.all(found.map(async({path,blob,size,optimized})=>
    ({path,size,optimized,current:await git('rev-parse','-q','--verify',sha+':'+path).catch(()=>'')===blob})));
}

const kb=bytes=>Math.round(bytes/1000)+' KB';
export const imageList=images=>images.map(({path,size,optimized,current})=>
  JSON.stringify(clean(path))+' '+kb(size)+', about '+kb(optimized)+' as WebP'+(current?'':', in an earlier commit')).join('; ');
const LISTED=20;
export const captureList=paths=>paths.slice(0,LISTED).map(path=>JSON.stringify(clean(path))).join(', ')+(paths.length>LISTED?' and '+(paths.length-LISTED)+' more':'');
// What the agent gets for one more turn. keep: the last commit that has to stay as it is.
export const imageRequest=(sha,{heavy,captures},keep)=>'The images in '+sha+' need a change before it can be published. '+
  (captures.length?'These are captures for the pull request, which do not go in the repository: '+captureList(captures)+'. '+
    'Choose at most the '+MOST+' that show the change best, even if the task asks for more. Write each one with image-optimize SOURCE '+FOLDER+'/NAME.webp and a one-line caption in NAME.txt next to it, and open the result to check it. '+
    'Then take all of them out of the commits, with their folder and any links to them. If one of them is part of the documentation, keep it and show it in a document outside that folder. ':'')+
  (heavy.length?'These documentation images take much more space than they need: '+imageList(heavy)+'. '+
    'For each one that is still in the checkout, run image-optimize SOURCE to write a .webp next to it, open the result to check that it is readable, remove the original with git rm and update every link to it. ':'')+
  'A new commit that only removes or replaces them is not enough, because a push publishes every commit. Rebuild the commits after '+keep+' so that none of them contains '+(captures.length?'the captures':'')+(captures.length&&heavy.length?' or ':'')+(heavy.length?'the originals':'')+'. '+
  'Keep '+keep+' and everything before it unchanged, keep all your other work, and redo merges of the base branch if you rebuild one. '+
  'Change nothing else. Then commit and submit again, with the summary of the whole work and not only of this step.';
