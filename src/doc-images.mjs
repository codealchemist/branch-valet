// Finds documentation images that take much more space than they need. A screenshot of
// a 3D scene is several times smaller as WebP, and a push publishes every version that
// was ever committed. The tool image-optimize of the agent image does the measuring.
// See docs/documentation-images.md.
import {posix} from 'node:path';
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

// The documentation images of every commit that GitHub does not have. published: the
// commits it has. added: the paths of the new ones.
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
  if(!changed.length)return {images:[],added:[]};
  const show=file=>git('cat-file','blob',sha+':'+file).catch(()=>''),linked=new Set();
  for(const file of [...documents].slice(0,LIMIT))for(const path of linkedImages(file,await show(file)))linked.add(path);
  const docs=changed.filter(({path})=>isDocImage(path,linked));
  // The same file can be in more than one place, and only one of them for the docs.
  const images=new Map(docs.map(({path,blob})=>[blob+path,{path,blob}]));
  return {images:[...images.values()],added:[...new Set(docs.filter(({added})=>added).map(({path})=>path))]};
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
export const pathList=paths=>paths.slice(0,LISTED).map(path=>JSON.stringify(clean(path))).join(', ')+(paths.length>LISTED?' and '+(paths.length-LISTED)+' more':'');
const rebuild=(keep,what)=>'Rebuild the commits after '+keep+' so that none of them contains '+what+'. '+
  'Keep '+keep+' and everything before it unchanged, keep all your other work, and redo merges of the base branch if you rebuild one. '+
  'Change nothing else. Then commit and submit again, with the summary of the whole work and not only of this step.';
// What the agent gets for one more turn. keep: the last commit that has to stay as it is.
export const imageRequest=(sha,images,keep)=>'The work in '+sha+' has documentation images that take much more space than they need: '+imageList(images)+'. '+
  'For each one that is still in the checkout, run image-optimize SOURCE to write a .webp next to it, open the result to check that it is readable, remove the original with git rm and update every link to it. '+
  'A new commit that only replaces them is not enough, because a push publishes every commit. '+rebuild(keep,'the originals');
export const screenshotRequest=(sha,paths,keep)=>'The work in '+sha+' adds images: '+pathList(paths)+'. '+
  'Screenshots are not published, also when the task asks for them. Take every screenshot out of the commits, with its folder if nothing else is left in it, and with any links to it. Do not put it anywhere else. '+
  'Keep an image that is not a screenshot, such as a diagram, only if a document needs it. If you keep all of them, submit again without changes. '+
  'A new commit that only removes a screenshot is not enough, because a push publishes every commit. '+rebuild(keep,'a screenshot');
