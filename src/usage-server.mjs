// The live usage page, opened with u in the Issues console or with branch-valet usage: a small server that only this computer can reach. It
// only reads the files that BranchValet saves anyway, and never asks GitHub, Docker or the
// accounts. The page is in web/, as plain files that need no build.
import {createHash,randomBytes} from 'node:crypto';
import {readdirSync,readFileSync,statSync} from 'node:fs';
import {createServer} from 'node:http';
import {extname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gather} from './dashboard-data.mjs';
import {exportFile} from './export.mjs';
import {openPage,readPage} from './usage-page.mjs';
import {usageRoot} from './usage.mjs';

const EVERY=2000,WAITING=16*1024*1024;
const WEB=fileURLToPath(new URL('../web/',import.meta.url));
const TYPES={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8'};
const PACKAGES={'lib/preact.js':'preact','lib/hooks.js':'preact/hooks','lib/htm.js':'htm'};

// Any file of web/, so that a new tab needs no change here. The pattern has no room for a
// folder above or a hidden file.
export function fileFor(path){
  if(Object.hasOwn(PACKAGES,path))return fileURLToPath(import.meta.resolve(PACKAGES[path]));
  return /^(?:[a-z-]+\/)*[a-z-]+\.(?:html|css|js)$/.test(path)?join(WEB,path):null;
}

// The list of packages is the only script inside the page.
function policy(page){
  const [,script]=/<script type="importmap">([^]*?)<\/script>/.exec(page),hash=createHash('sha256').update(script).digest('base64');
  return ["default-src 'none'","script-src 'self' 'sha256-"+hash+"'","style-src 'self'","connect-src 'self'",'img-src data:',
    "base-uri 'none'","form-action 'none'","frame-ancestors 'none'"].join('; ');
}

// Changes when a record, a reading or the export does.
function version(){
  const root=usageRoot(),stamp=file=>{
    try{const {mtimeMs,size}=statSync(file);return [file,mtimeMs,size].join();}catch(error){if(error.code==='ENOENT')return '';throw error;}
  };
  let names=[];
  try{names=readdirSync(root).filter(name=>/\.jsonl?$/.test(name)).sort();}catch(error){if(error.code!=='ENOENT')throw error;}
  return [...names.map(name=>join(root,name)),exportFile()].map(stamp).join('\n');
}

export function workNow({errors,consoles,running,titleOf}=gather()){
  return {errors,console:consoles.some(item=>item.open),
    running:running.map(({repo,on,number,agent,started,step,inLine})=>({repo,on,number,agent,started,step,inLine:Boolean(inLine),title:titleOf({repo,on,number})}))};
}

export async function serve({every=EVERY,read=readPage,work=workNow,changed=version}={}){
  // Better now than when the page asks for them.
  try{for(const path in PACKAGES)readFileSync(fileFor(path));}
  catch{throw Error('The packages of the usage page are missing. Run npm install in the BranchValet folder.');}
  // Another program or web page of this computer does not know the key. It changes each time.
  const key=randomBytes(24).toString('base64url'),pages=new Set(),last={};
  let seen,address;
  const send=(page,event)=>{if(last[event])page.write('event: '+event+'\ndata: '+last[event]+'\n\n');};
  function publish(event,data){
    const text=JSON.stringify(data);
    if(text===last[event])return;
    last[event]=text;
    for(const page of pages){
      // A page that stopped reading connects again and gets the last data.
      if(page.writableLength>WAITING)page.destroy();
      else send(page,event);
    }
  }
  let data=null,failed=false;
  function look(){
    // A damaged file must not close the page: it keeps the last data and says so.
    try{
      const now=changed();
      if(now!==seen||failed){data=read();seen=now;failed=false;publish('usage',{data});}
    }catch{failed=true;publish('usage',{data,failed});}
    try{publish('work',work());}catch{publish('work',{errors:['work'],console:false,running:[]});}
  }
  function answer(request,response){
    const headers={'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','cross-origin-resource-policy':'same-origin'};
    const refuse=status=>response.writeHead(status,headers).end();
    // Without this a web page could reach the server through a name that points here.
    if(request.headers.host!==address)return refuse(403);
    if(request.method!=='GET')return refuse(405);
    const start='/'+key+'/',path=request.url.split('?')[0];
    if(!path.startsWith(start))return refuse(404);
    const name=path.slice(start.length)||'index.html';
    if(name==='events'){
      response.writeHead(200,{...headers,'content-type':'text/event-stream'});
      response.on('error',()=>{}).on('close',()=>pages.delete(response));
      // Nothing is read while no page is open, so what is known can be old.
      if(!pages.size)look();
      pages.add(response);
      for(const event of ['usage','work'])send(response,event);
      return;
    }
    const file=fileFor(name);
    let body;
    try{body=file&&readFileSync(file);}catch{}
    if(!body)return refuse(404);
    const page=extname(file)==='.html';
    response.writeHead(200,{...headers,'content-type':TYPES[extname(file)]||TYPES['.js'],...(page?{'content-security-policy':policy(body.toString())}:{})}).end(body);
  }
  const server=createServer(answer);
  await new Promise((done,fail)=>server.once('error',fail).listen(0,'127.0.0.1',done));
  address='127.0.0.1:'+server.address().port;
  const timer=setInterval(()=>{if(pages.size)look();},every);
  return {
    url:'http://'+address+'/'+key+'/',
    // The pages keep what they show and say that it is no longer live.
    async close(){
      clearInterval(timer);
      const closed=new Promise(done=>server.close(done));
      for(const page of pages)page.end('event: end\ndata: null\n\n');
      setTimeout(()=>server.closeAllConnections(),500).unref();
      await closed;
    }
  };
}

// The page of a console that stays open. All its pages share one server, which ends with
// the console.
let shared;
export const usageOpen=()=>Boolean(shared);
export async function openUsage({start=serve,open=openPage}={}){
  shared||=start().then(server=>{
    process.once('exit',()=>void server.close());
    return server;
  });
  try{open((await shared).url);}
  catch(error){shared=undefined;throw error;}
}
