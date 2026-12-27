// Turns an image of a pull request into a plain PNG that is safe to show. Decoding
// happens in a throwaway container without network, files or credentials. The original
// bytes never reach the terminal, which has had flaws that a crafted file can use.
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {finish,hold,release} from './docker-cleanup.mjs';
import {pngSize} from './image-viewer.mjs';
import {clean} from './pr-model.mjs';

const exec=promisify(execFile);
const image=()=>process.env.AGENT_SANDBOX_IMAGE||'branch-valet-agent-sandbox:local';
const LIMIT=20<<20;
// Prints one line of JSON and then the PNG. The PNG keeps no metadata, so what the
// original has is reported next to it.
const decode=`
import io, json, sys
from PIL import Image, ImageOps
try:
    with Image.open(io.BytesIO(sys.stdin.buffer.read()), formats=("PNG", "JPEG", "WEBP", "GIF", "BMP", "TIFF")) as source:
        if source.width * source.height > 24_000_000:
            raise ValueError("it exceeds 24 megapixels")
        about = {"frames": getattr(source, "n_frames", 1), "place": bool(source.getexif().get_ifd(0x8825)), "size": source.size}
        source.seek(0)
        picture = ImageOps.exif_transpose(source).convert("RGBA")
    picture.thumbnail((2560, 2560), Image.Resampling.LANCZOS)
    output = io.BytesIO()
    picture.save(output, "PNG")
except Exception as error:
    sys.exit(str(error)[:200])
sys.stdout.buffer.write(json.dumps(about).encode() + b"\\n" + output.getvalue())
`;

export const cleanArgs=(name,labels,command,env=[])=>['run','--rm','--pull=never','-i','--name',name,...labels,'--network','none','--read-only',
  '--cap-drop','ALL','--security-opt','no-new-privileges','--memory','768m','--cpus','1','--pids-limit','64',
  '--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=64m',...env.flatMap(value=>['-e',value]),'--entrypoint','/usr/bin/timeout',image(),'-k','2','25',...command];

// One short container at a time, opened by a key press, so it takes no turn of the scheduler.
async function throwaway(command,input,{run=exec,encoding='buffer',env}={}){
  const name='image-'+randomUUID(),labels=hold(name);
  try{
    const task=run('docker',cleanArgs(name,labels,command,env),{encoding,timeout:40000,maxBuffer:64<<20});
    task.child?.stdin.on('error',()=>{});task.child?.stdin.end(input);
    const {stdout}=await task;
    release(name);
    return stdout;
  }catch(error){
    // Docker may still have it, for example after a timeout.
    await finish(name,{containers:[name]},{run:args=>run('docker',args,{timeout:30000})});
    const reason=clean(String(error.stderr||error.message)).replace(/\s+/g,' ').trim().slice(-300);
    throw Error(error.code===125?'Docker could not open the image. '+reason:'It could not be read as an image ('+(reason||'no reason given')+').');
  }
}

export async function cleanImage(bytes,options){
  if(!bytes.length)throw Error('The file is empty.');
  if(bytes.length>LIMIT)throw Error('The image is over 20 MB.');
  const output=await throwaway(['python3','-I','-c',decode],bytes,options),end=output.indexOf(10);
  const about=JSON.parse(output.toString('utf8',0,end)),png=output.subarray(end+1);
  return {png,size:pngSize(png),note:[about.frames>1&&'only the first of '+Number(about.frames)+' frames',about.place&&'THE FILE ALSO SAYS WHERE IT WAS TAKEN'].filter(Boolean).join(' · ')};
}

// The small WebP that is uploaded for an image of the agent, without metadata.
export async function optimizeImage(bytes,options){
  if(!bytes.length)throw Error('The file is empty.');
  return throwaway(['sh','-c','cat > /tmp/source && image-optimize /tmp/source /tmp/result.webp > /dev/null && cat /tmp/result.webp'],bytes,options);
}

// images: [{name, load()}], where load() returns the original bytes.
export function imageSource(title,images,{start=0,...options}={}){
  const named=new Map(images.map((item,i)=>[clean(item.name).replace(/\s+/g,' ')+(images.findIndex(other=>other.name===item.name)<i?' ('+(i+1)+')':''),item]));
  return {title,empty:'No images.',start,list:async()=>[...named.keys()],
    read:async name=>cleanImage(await named.get(name).load(),options),
    blocks:async(name,png,box)=>String(await throwaway(['sh','-c','cat > /tmp/image.png && exec image-preview --color /tmp/image.png'],png,
      {...options,encoding:'utf8',env:['COLUMNS='+box.columns,'LINES='+(box.rows+3)]}))};
}
export const isImage=path=>/\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif)$/i.test(path);
