// Reads the plan that BMAD 7 writes, its ticket tree: a folder for the initiative or the epic,
// with tickets.toml in the order of the work, one file per detailed story and a result file
// that says how far each one is. It gives the same stories as bmad-stories.mjs, so the rest of
// BranchValet does not notice the format. It only works with text. See docs/bmad.md.
import {posix} from 'node:path';
import {storyChange} from './change-types.mjs';
import {stripHtmlComments} from './html-text.mjs';

const {basename,dirname}=posix;
const lf=text=>String(text??'').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
const oneLine=text=>String(text??'').replace(/\s+/g,' ').trim();
const list=value=>Array.isArray(value)?value:value===undefined||value===''?[]:[value];
const flag=value=>String(value).toLowerCase()==='true';

// The part of TOML that a breakdown can have: tables, lists of tables, strings, numbers, true,
// false, lists and tables in one line. Anything else is an error, never a guess.
export function parseToml(source){
  const text=lf(source),root=Object.create(null);
  let at=0,table=root;
  const fail=reason=>{throw Error('line '+text.slice(0,at).split('\n').length+': '+reason);};
  const space=lines=>{for(;;){
    const found=(lines?/[ \t\n]+|#[^\n]*/y:/[ \t]+|#[^\n]*/y);found.lastIndex=at;
    const part=found.exec(text);
    if(!part)return;
    at+=part[0].length;
  }};
  const take=pattern=>{pattern.lastIndex=at;const found=pattern.exec(text);if(found)at+=found[0].length;return found;};
  const escaped=part=>part.replace(/\\(?:u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|\n\s*|[ \t]+\n\s*|([^]))/g,(whole,short,long,one)=>{
    if(short||long){const code=parseInt(short||long,16);if(code>0x10ffff)fail('a character that does not exist');return String.fromCodePoint(code);}
    if(!one)return '';
    const known={b:'\b',t:'\t',n:'\n',f:'\f',r:'\r',e:'\x1b','"':'"','\\':'\\'}[one];
    return known??fail('an unknown escape \\'+one);
  });
  function string(){
    let found=take(/"""\n?((?:[^\\"]|\\[^]|"{1,2}(?!"))*"{0,2})"""/y);if(found)return escaped(found[1]);
    found=take(/'''\n?([^]*?'{0,2})'''(?!')/y);if(found)return found[1];
    found=take(/"((?:[^"\\\n]|\\[^\n])*)"/y);if(found)return escaped(found[1]);
    found=take(/'([^'\n]*)'/y);return found?.[1];
  }
  function key(){
    const path=[];
    do{space();const name=string()??take(/[\w-]+/y)?.[0];if(name===undefined)fail('a name was expected');path.push(name);space();}while(take(/\./y));
    return path;
  }
  function put(target,path,value){
    for(const name of path.slice(0,-1)){target=target[name]??=Object.create(null);if(typeof target!=='object'||Array.isArray(target))fail('"'+name+'" is already a value');}
    if(path.at(-1) in target)fail('"'+path.at(-1)+'" is there twice');
    target[path.at(-1)]=value;
  }
  function value(){
    const word=string();if(word!==undefined)return word;
    if(take(/\[/y)){
      const out=[];
      for(;;){space(true);if(take(/\]/y))return out;out.push(value());space(true);if(!take(/,/y)){if(take(/\]/y))return out;fail('the list does not end');}}
    }
    if(take(/\{/y)){
      const out=Object.create(null);
      for(;;){space(true);if(take(/\}/y))return out;const path=key();if(!take(/=/y))fail('= was expected');space();put(out,path,value());space(true);if(!take(/,/y)){if(take(/\}/y))return out;fail('the table does not end');}}
    }
    const other=take(/[^\s,\]}#]+/y)?.[0];
    if(other==='true'||other==='false')return other==='true';
    if(/^[+-]?(?:0|[1-9](?:_?\d)*)$/.test(other||''))return Number(other.replaceAll('_',''));
    // Such as 1.10 without quotes, or a date. They stay text, and an id never looks like that.
    if(/^[+-]?\d[\d_.eE+:TZ-]*$/.test(other||''))return {number:other};
    return fail('a value was expected');
  }
  for(;;){
    space(true);
    if(at>=text.length)return root;
    const many=take(/\[\[/y),one=!many&&take(/\[/y);
    if(many||one){
      const path=key();if(!take(many?/\]\]/y:/\]/y))fail('] was expected');
      let parent=root;
      for(const name of path.slice(0,-1)){parent=parent[name]??=Object.create(null);if(Array.isArray(parent))parent=parent.at(-1);if(!parent||typeof parent!=='object')fail('"'+name+'" is already a value');}
      const name=path.at(-1);
      if(many){const rows=parent[name]??=[];if(!Array.isArray(rows))fail('"'+name+'" is not a list of tables');rows.push(table=Object.create(null));}
      else{if(name in parent)fail('"'+name+'" is there twice');parent[name]=table=Object.create(null);}
    }else{const path=key();if(!take(/=/y))fail('= was expected');space();put(table,path,value());}
    space();
    if(at<text.length&&text[at]!=='\n')fail('nothing more was expected in this line');
  }
}

// {data, body}. data has the simple values of the first lines between ---: text, lists and
// lists with one item per line. Deeper ones are left out.
export function frontmatter(source){
  const text=lf(source),found=/^---[ \t]*\n([\s\S]*?\n)?---[ \t]*(?:\n|$)/.exec(text),data={};
  if(!found)return {data,body:text};
  const plain=part=>{
    const quoted=/^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)')[ \t]*(?:#.*)?$/.exec(part);
    if(quoted)return quoted[1]!==undefined?quoted[1].replace(/\\(.)/g,(whole,one)=>({n:'\n',t:'\t'})[one]??one):quoted[2].replaceAll("''","'");
    return part.replace(/(?:^|\s)#.*$/,'').trim();
  };
  let name='';
  for(const line of (found[1]||'').split('\n')){
    const pair=/^([\w-]+)[ \t]*:(?:[ \t]+(.*))?$/.exec(line),item=/^[ \t]*-[ \t]+(.*)$/.exec(line);
    if(pair){
      name=pair[1];const value=(pair[2]||'').trim(),inline=/^\[(.*)\][ \t]*(?:#.*)?$/.exec(value);
      data[name]=inline?(inline[1].match(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,\s][^,]*/g)||[]).map(part=>plain(part.trim())).filter(Boolean):plain(value);
    }else if(item&&name&&(data[name]===''||Array.isArray(data[name])))(data[name]||=[]).push(plain(item[1].trim()));
  }
  return {data,body:text.slice(found[0].length)};
}

const KINDS=['program','initiative','epic'],LEAVES=['story','bug','spike'];
const CONTAINER=/^(program|initiative|epic)-[^/]+$/;
// The folders of plans: the outermost ones, never the epics inside an initiative.
export function treeRoots(paths){
  const found=new Set();
  for(const path of paths){
    const parts=path.split('/'),at=parts.findIndex((part,i)=>i<parts.length-1&&CONTAINER.test(part)&&(parts[i+1]===part+'.md'||parts[i+1]==='tickets'));
    if(at>=0)found.add(parts.slice(0,at+1).join('/'));
  }
  return [...found].sort();
}
// Which plan counts, and its files. chosen is the folder of the setting. problem says why none
// does. Issues carry the number of the story, so two plans at the same time would mix them.
export function chooseTree(paths,chosen){
  const own=chosen&&chosen.replace(/\/+$/,''),all=treeRoots(paths);
  const roots=own?all.filter(root=>root===own||root.startsWith(own+'/')||own.startsWith(root+'/')):all;
  if(!roots.length)return {root:'',files:[],problem:''};
  const root=own&&roots.length===1&&own.startsWith(roots[0]+'/')&&CONTAINER.test(basename(own))?own:roots.length===1?roots[0]:'';
  if(!root)return {root:'',files:[],roots,problem:'There are several plans: '+roots.join(', ')+'. Name the one to use as "epics" under "planning".'};
  const files=paths.filter(path=>path.startsWith(root+'/')&&/^(?:tickets\.toml|[^/]+\.md)$/.test(basename(path))&&(basename(dirname(path))==='tickets'||basename(path)===basename(dirname(path))+'.md'&&CONTAINER.test(basename(dirname(path)))));
  return {root,files,problem:''};
}

// An id of BMAD: a number, or letters and digits.
const id=value=>typeof value==='number'?String(value):/^[a-z\d][\w-]*$/i.test(value??'')?String(value).replace(/^0+(?=\d+$)/,''):'';
const DONE=['done'],SATISFIED=['done','in-review','built'];

// files is [{path, text}] of one plan, see chooseTree(). Returns {kind, title, refined, epics,
// problems}. Each story has what bmad-stories.mjs gives, and scope, the folder of the plan.
export function readTree(root,files){
  const problems=[],byPath=new Map(files.map(({path,text})=>[path,text]));
  const spec=folder=>{const text=byPath.get(folder+'/'+basename(folder)+'.md');return text===undefined?null:frontmatter(text);};
  const breakdown=folder=>{
    const path=folder+'/tickets/tickets.toml',text=byPath.get(path);
    if(text===undefined)return {};
    try{
      const data=parseToml(text);
      for(const kind of ['initiative','epic','entry'])if(data[kind]!==undefined&&(!Array.isArray(data[kind])||data[kind].some(row=>!row||typeof row!=='object')))throw Error('"'+kind+'" must be a list of tables');
      return data;
    }catch(error){problems.push(path+' cannot be read: '+error.message+'.');return {broken:true};}
  };
  const own=spec(root),kind=KINDS.includes(own?.data.type)?own.data.type:CONTAINER.exec(basename(root))?.[1]||'',top=breakdown(root);
  const out={kind,title:own?.data.title||heading(own?.body)||basename(root),refined:own?.data.refined!=='false',epics:[],problems};
  if(kind==='program'||top.initiative){
    problems.push(basename(root)+' holds several initiatives. Name the folder of one as "epics" under "planning".');
    return out;
  }
  const inside=[...new Set(files.map(({path})=>path.startsWith(root+'/tickets/')?path.slice(root.length+9).split('/'):[]).filter(parts=>parts.length>1&&/^epic-/.test(parts[0])).map(parts=>parts[0]))];
  const listed=list(top.epic).filter(row=>typeof row.slug==='string');
  // Without epics inside, the plan itself holds the stories, and counts as epic 1.
  const folders=listed.length||inside.length?[
    ...listed.map(row=>({number:id(row.id),slug:row.slug,title:oneLine(row.title),after:list(row.after).map(item=>item?.epic??item),folder:root+'/tickets/'+row.slug})),
    ...inside.filter(slug=>!listed.some(row=>row.slug===slug)).map(slug=>({number:'',slug,title:'',folder:root+'/tickets/'+slug}))
  ]:[{number:'1',slug:basename(root),title:out.title,folder:root}];
  for(const item of folders){
    const file=spec(item.folder),status=file?.data.status||'';
    if(status==='dropped')continue;
    if(!/^\d+$/.test(item.number)){problems.push(item.slug+' has no number in '+root+'/tickets/tickets.toml, so its stories are left out.');continue;}
    if(out.epics.some(epic=>epic.epic===item.number)){problems.push('Two epics have the number '+item.number+'. Only the first one counts.');continue;}
    const epic={epic:item.number,title:file?.data.title||item.title||heading(file?.body)||item.slug,slug:item.slug,body:file?.body.replace(/^\s*#[ \t]+[^\n]*\n?/,'').trim()||'',tracker:oneLine(file?.data.tracker_id),path:item.folder+'/'+basename(item.folder)+'.md',
      written:Boolean(file),refined:Boolean(file)&&file.data.refined!=='false',closed:status==='done',gates:[...list(file?.data.after),...(item.after||[])],stories:[]};
    const data=item.folder===root?top:breakdown(item.folder);
    epic.broken=data.broken;
    epic.stories=stories(item,data,files,problems);
    // An initiative that nobody divided yet has no epics.
    if(item.folder===root&&kind==='initiative'&&!epic.stories.length)continue;
    out.epics.push(epic);
  }
  order(out.epics,root);
  return out;
}
const heading=text=>oneLine(/^ {0,3}#[ \t]+(.+?)[ \t]*#*[ \t]*$/m.exec(text||'')?.[1]||'').replace(/^(?:epic|initiative)\s*[:.–—-]\s*/i,'');

function stories({number:epic,folder},data,files,problems){
  const at=folder+'/tickets',leaves=[],results=[],rows=[];
  for(const {path,text} of files)if(dirname(path)===at&&path.endsWith('.md')){
    const {data:own,body}=frontmatter(text);
    if(LEAVES.includes(own.type))leaves.push({path,own,body,id:id(own.id)});
    else if('ticket' in own)results.push({path,own});
  }
  const add=(own,entry={})=>{
    const files=leaves.filter(leaf=>leaf.id===own),leaf=files[0];
    rows.push({own,entry,leaf,extra:files.slice(1).map(({path})=>path)});
  };
  for(const entry of list(data.entry)){
    const own=id(entry.id);
    if(!/^\d+[a-z]?$/.test(own))problems.push('A story in '+at+'/tickets.toml has the id '+(own||'missing')+'. BranchValet needs a number, so it is left out.');
    else if(rows.some(row=>row.own===own))problems.push('Two stories in '+at+'/tickets.toml have the id '+own+'. Only the first one counts.');
    else add(own,entry);
  }
  // Files that the list does not name come last, as BMAD does.
  for(const leaf of leaves.filter(leaf=>!rows.some(row=>row.own===leaf.id))){
    if(!/^\d+[a-z]?$/.test(leaf.id))problems.push(leaf.path+' has no number, so it is left out.');
    else if(!rows.some(row=>row.own===leaf.id))add(leaf.id);
  }
  return rows.map(({own,entry,leaf,extra})=>{
    const name=leaf&&basename(leaf.path,'.md'),told=results.filter(item=>id(item.own.ticket)===own||name&&item.own.ticket===name),result=told[0];
    const status=(result?result.own.status:leaf?.own.status)||'',detailed=Boolean(leaf)&&flag(leaf.own.refined);
    const hitl=flag(leaf?leaf.own.hitl:entry.hitl),open=leaf?[...stripHtmlComments(leaf.body).matchAll(/^[ \t]*(?:[-*][ \t]+)?\**Unknown:?\**:?[ \t]+(.+)$/gm)].map(found=>oneLine(found[1])).join('; '):oneLine(entry.unknown);
    // A bug of BMAD is a fix, unless it says something else.
    const said=storyChange(oneLine(leaf?.own.change)||oneLine(entry.change)||(oneLine(leaf?.own.type||entry.type)==='bug'?'fix':''),oneLine(leaf?.own.release)||oneLine(entry.release));
    const problem=extra.length?'There are several files for it: '+[leaf.path,...extra].join(', ')
      :told.length>1?'There are several results for it: '+told.map(({path})=>path).join(', ')
      :!['','draft','ready-for-dev','in-progress','blocked','in-review','built','done','dropped'].includes(status)?'BranchValet does not know its status "'+oneLine(status)+'".'
      :status==='blocked'?'BMAD marked it as blocked'+(result?.own.blocked_reason?': '+oneLine(result.own.blocked_reason):'.')
      :['in-progress','in-review','built','done','dropped'].includes(status)?''
      :said.wrong?said.wrong
      :open?'It has an open question: '+open:'',question=detailed&&open&&problem.endsWith(open)?open:'';
    // Only the list has these two. A person approves the plan before the build, or the result after it.
    const planCheck=flag(entry.plan_checkpoint),doneCheck=flag(entry.done_checkpoint);
    const context=list(leaf?.own.context).map(path=>path.replace(/^\{project-root\}\//,''));
    const body=leaf?[leaf.body.replace(/^\s*#[ \t]+[^\n]*\n?/,'').replaceAll('{project-root}/','').trim(),...(context.length?['## Context\n\n'+context.map(path=>'- `'+path.replaceAll('`','')+'`').join('\n')]:[])].join('\n\n').trim():oneLine(entry.description);
    return {number:epic+'.'+own,epic,title:oneLine(leaf?.own.title)||oneLine(entry.title)||name||'Story '+epic+'.'+own,path:leaf?.path||at+'/tickets.toml',body,detailed,status,problem,change:said.change,release:said.release,hitl,planCheck,doneCheck,question,
      kind:LEAVES.includes(leaf?.own.type||entry.type)?leaf?.own.type||entry.type:'story',risk:['low','medium','high'].includes(leaf?.own.risk||entry.risk)?leaf?.own.risk||entry.risk:'',tracker:oneLine(leaf?.own.tracker_id),
      before:list(leaf&&'after' in leaf.own?leaf.own.after:entry.after)};
  });
}

// The state of each story, with the words of bmad-stories.mjs. As in BMAD, a story waits only
// for what it names under after, or for what its whole epic waits for. blockers has all of
// that, finished or not: numbers of stories, and epics such as "epic 2".
function order(epics,scope){
  const all=epics.flatMap(epic=>epic.stories),dropped=new Set(all.filter(story=>story.status==='dropped').map(story=>story.number));
  for(const epic of epics)epic.stories=epic.stories.filter(story=>story.status!=='dropped');
  const plan=epics.flatMap(epic=>epic.stories),finished=(story,words=SATISFIED)=>words.includes(story.status);
  for(const epic of epics)for(const story of epic.stories){
    const waits=new Set(),blockers=new Set();
    let wrong='';
    const need=(value,sibling)=>{
      const text=typeof value==='object'?String(value?.number??''):String(value),whole=epics.find(item=>item.slug===text||!sibling&&item.epic===text);
      if(whole){
        blockers.add('epic '+whole.epic);
        if(whole.closed)return;
        const left=whole.stories.filter(other=>!finished(other,DONE));
        if(!whole.stories.length)wrong||='It comes after epic '+whole.epic+', which has no stories yet.';
        for(const other of left)waits.add(other);
        return;
      }
      const number=/^\d+\.\d+[a-z]?$/.test(text)?text:sibling&&/^\d+[a-z]?$/.test(text)?epic.epic+'.'+text:'';
      const other=plan.find(item=>item.number===number)||plan.find(item=>item.epic===epic.epic&&basename(item.path,'.md')===text.replace(/\.md$/,''));
      if(dropped.has(number))wrong||='It comes after story '+number+', which was dropped.';
      else if(!other||other===story)wrong||='It comes after "'+oneLine(text)+'", which is not in the plan.';
      else{blockers.add(other.number);if(!finished(other))waits.add(other);}
    };
    for(const value of story.before)need(value,true);
    for(const value of epic.gates)need(value,false);
    delete story.before;
    const last=plan.filter(other=>waits.has(other)).at(-1);
    if(last&&plan.indexOf(last)>plan.indexOf(story))wrong||='It comes after story '+last.number+', which is later in the plan.';
    const started={'in-progress':'progress','in-review':'review',built:'review',done:'done'}[story.status];
    Object.assign(story,{tree:true,scope,after:last?.number||'',blockers:[...blockers]});
    if(!started)story.problem||=!story.detailed?'':wrong||(!story.body?'It has no text.':story.title.length>256?'Its title is longer than 256 characters.':'');
    story.state=story.problem?'check':started||(!story.detailed?'detail':last?'waiting':'ready');
  }
}
