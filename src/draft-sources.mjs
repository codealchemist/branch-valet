// Where new issues come from: ideas you type, bullet lists that stay linked to
// their file, and issues an agent found in any other text file.
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,readdirSync,renameSync,statSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,dirname,join,relative,resolve} from 'node:path';
import {markTodo,parseTodo} from './issue-drafts.mjs';
import {stateRoot} from './state-root.mjs';

const hash=text=>createHash('sha256').update(text).digest('hex');
const LIMIT=200*1024;
const TEXT=/\.(?:md|markdown|mdx|txt|text|rst|org|adoc|csv)$/i;
const TODO=/^todos?(?:\.\w+)?$/i;
const SKIP=new Set(['node_modules','dist','build','coverage','vendor','target']);

export function readText(path){
  const info=statSync(path);
  if(!info.isFile())throw Error('Choose a file.');
  if(info.size>LIMIT)throw Error('The file is larger than 200 KB. Split it first.');
  const bytes=readFileSync(path);
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw Error('This is not a text file.');}
  if(text.includes('\0'))throw Error('This is not a text file.');
  if(!text.trim())throw Error('The file is empty.');
  return text;
}
// open: bullets that can become issues. list: whether one issue per bullet is
// the better way to read the file.
export function inspect(path){
  const text=readText(path),items=parseTodo(text),content=value=>value.split(/\r?\n/).filter(line=>line.trim()&&!/^#{1,6}\s/.test(line)).length;
  const open=items.filter(item=>!item.done&&!item.issues.length).length;
  return {text,open,list:open>0&&(TODO.test(basename(path))||items.reduce((sum,item)=>sum+content(item.text),0)>=content(text))};
}

// Text files of the project, todo.md first. A typed or dropped path that
// starts with / ~ or . lists that folder instead.
export function findFiles(project,query='',home=homedir()){
  const typed=query.trim().replace(/^(['"])(.*)\1$/,'$2').replace(/\\(.)/g,'$1');
  if(/^(?:~|\/|\.\.?(?:\/|$))/.test(typed)){
    const full=resolve(project,typed.replace(/^~(?=\/|$)/,home)),inside=/(?:^~|\/|^\.\.?)$/.test(typed);
    const dir=inside?full:dirname(full),part=inside?'':basename(full).toLowerCase();
    let entries;
    try{entries=readdirSync(dir,{withFileTypes:true});}catch{return [];}
    const prefix=inside?typed.replace(/\/?$/,'/'):typed.slice(0,typed.lastIndexOf('/')+1);
    return entries.filter(entry=>entry.name.toLowerCase().startsWith(part)&&(part.startsWith('.')||!entry.name.startsWith('.'))&&
        (entry.isDirectory()||TEXT.test(entry.name)||TODO.test(entry.name)||entry.name.toLowerCase()===part))
      .map(entry=>({path:join(dir,entry.name),label:prefix+entry.name+(entry.isDirectory()?'/':''),dir:entry.isDirectory()}))
      .sort((a,b)=>a.dir-b.dir||a.label.localeCompare(b.label)).slice(0,200);
  }
  const found=[],queue=[[project,0]];
  let seen=0;
  while(queue.length&&seen<5000){
    const [dir,depth]=queue.shift();
    let entries;
    try{entries=readdirSync(dir,{withFileTypes:true});}catch{continue;}
    for(const entry of entries){
      seen++;
      if(entry.name.startsWith('.')||SKIP.has(entry.name))continue;
      if(entry.isDirectory()){if(depth<4)queue.push([join(dir,entry.name),depth+1]);}
      else if(entry.isFile()&&(TEXT.test(entry.name)||TODO.test(entry.name)))found.push({path:join(dir,entry.name),depth,name:entry.name});
    }
  }
  const words=typed.toLowerCase().split(/\s+/).filter(Boolean);
  return found.map(file=>({...file,label:relative(project,file.path)})).filter(file=>words.every(word=>file.label.toLowerCase().includes(word)))
    .sort((a,b)=>TODO.test(b.name)-TODO.test(a.name)||a.depth-b.depth||a.label.localeCompare(b.label)).map(({path,label})=>({path,label,dir:false}));
}

// Saved outside the project, so drafts survive a restart.
export function draftSources(repo,root=stateRoot()){
  const dir=join(root,'drafts'),path=join(dir,hash(repo)+'.json');
  let data={sources:[],entries:{}};
  try{data=JSON.parse(readFileSync(path,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
  function write(){
    mkdirSync(dir,{recursive:true,mode:0o700});
    const temp=path+'.'+randomUUID();
    writeFileSync(temp,JSON.stringify(data),{mode:0o600});
    renameSync(temp,path);
  }
  const fileId=file=>hash(file).slice(0,12);
  function put(source){data.sources=[...data.sources.filter(other=>other.id!==source.id),source];write();return source;}
  function remove(id){
    data.sources=data.sources.filter(source=>source.id!==id);
    for(const key of Object.keys(data.entries))if(key.startsWith(id+':'))delete data.entries[key];
    write();
  }
  return {
    modelFor(provider){return data.models?.[provider];},
    setModel(provider,model){data.models={...data.models,[provider]:model};write();},
    get provider(){return data.provider;},
    setProvider(provider){data.provider=provider;write();},
    read:()=>data.entries,
    save:write,
    remove,
    // problems: files that could not be read. A deleted file leaves the list.
    load(){
      const items=[],problems=[];
      for(const source of [...data.sources]){
        let own=source.items;
        if(source.kind==='list')try{own=parseTodo(readFileSync(source.path,'utf8'));}
        catch(error){
          problems.push(source.name+(error.code==='ENOENT'?' no longer exists.':' cannot be read: '+error.message));
          if(error.code==='ENOENT'){data.sources=data.sources.filter(other=>other!==source);write();}
          continue;
        }
        const {id,name,kind}=source;
        items.push(...own.map(item=>({done:false,issues:[],section:'',...item,id:id+':'+item.id,key:item.id,source:{id,name,kind}})));
      }
      return {items,problems};
    },
    idOf:fileId,
    addIdea(text){const id=randomUUID().slice(0,12);put({id,kind:'idea',name:'Your idea',items:[{id:'1',text}]});return id+':1';},
    addList:file=>put({id:fileId(file),kind:'list',name:basename(file),path:file}).id,
    addNotes:(file,items)=>put({id:fileId(file),kind:'notes',name:basename(file),path:file,items:items.map((item,i)=>({...item,id:String(i+1)}))}).id,
    // Records the issues of an item. A bullet list gets the numbers in the file.
    // Returns false when the bullet is no longer there.
    mark(item,numbers){
      const source=data.sources.find(other=>other.id===item.source.id);
      if(!source)return true;
      if(source.kind==='list')return markTodo(source.path,item.key,numbers);
      source.items.find(other=>other.id===item.key).issues=numbers;
      if(source.items.every(other=>other.issues?.length))remove(source.id);
      else write();
      return true;
    }
  };
}
