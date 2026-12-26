// The third-party images that BranchValet downloads, and which ones it has replaced.
// Another project can have downloaded the same image, so only the downloads that
// BranchValet made itself are recorded, and only those are ever removed.
import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

// Official ghcr.io/google/osv-scanner v2.8.0 multi-platform manifest.
export const scannerImage='ghcr.io/google/osv-scanner@sha256:ac5adadd5ad1bedcb2b09b68f7955084237754dbcc2cb77220fdb05d3d71cb7e';
// Official ghcr.io/gitleaks/gitleaks v8.30.1 multi-platform manifest.
export const secretImage='ghcr.io/gitleaks/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f';
export const toolImages=[scannerImage,secretImage];
// Work started before an update still needs the previous image.
const GRACE=48*3600000;

const root=()=>process.env.DISPATCH_STATE_DIR||join(homedir(),'.branch-valet');
const file=()=>join(root(),'images.json');
function read(){
  try{return JSON.parse(readFileSync(file(),'utf8'));}
  catch(error){if(error.code==='ENOENT')return {};throw error;}
}
function save(images){
  mkdirSync(root(),{recursive:true,mode:0o700});
  const temp=file()+'.'+process.pid+'.tmp';
  writeFileSync(temp,JSON.stringify(images),{mode:0o600});renameSync(temp,file());
}
// {image: {pulled, replaced}}. replaced is when a sweep first saw another version in use.
export const recordPull=(image,now=Date.now())=>save({...read(),[image]:{pulled:now}});
export const forget=image=>{const images=read();delete images[image];save(images);};
export function replaced(current=toolImages,now=Date.now()){
  const images=read(),old=[];
  let changed=false;
  for(const [image,info] of Object.entries(images)){
    if(current.includes(image)){if(info.replaced){delete info.replaced;changed=true;}}
    else if(!info.replaced){info.replaced=now;changed=true;}
    // Exact versions only: a name with a tag could belong to someone else.
    else if(now-info.replaced>=GRACE&&/^[\w./-]+@sha256:[0-9a-f]{64}$/.test(image))old.push(image);
  }
  if(changed)save(images);
  return old;
}
