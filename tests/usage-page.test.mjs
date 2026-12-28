import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFileSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {render} from 'preact';
import {html} from '../web/html.js';
import {lookup,tasksOfDay} from '../web/usage.js';
import {Page,TABS} from '../web/app.js';
import {spending} from '../web/spending.js';
import {windowLine} from '../web/parts/window-line.js';
import {taskRows} from '../web/tabs/tasks.js';
import {estimate} from '../src/usage-estimates.mjs';
import {pageData} from '../src/usage-page.mjs';
import {fileFor,openUsage,serve,usageOpen,workNow} from '../src/usage-server.mjs';
import {fakePage} from './fake-page.mjs';

const MINUTE=60000,HOUR=60*MINUTE,NOON=new Date(2026,11,26,12).getTime(),RESET=NOON+3*HOUR;
const BAD='</script><script>alert(1)</script>';
const run=(id,from,to,more={})=>({id,agent:'claude',repo:'acme/game',on:'issue',number:7,work:'development',started:NOON+from*MINUTE,ended:NOON+to*MINUTE,ok:true,complete:true,weight:1,
  tokens:{input:1000,cacheRead:5000,cacheWrite:0,output:200},models:{'claude-opus-5-6':{}},...more});
const reading=(minute,usedPercent)=>({agent:'claude',at:NOON+minute*MINUTE,windows:[{minutes:300,usedPercent,availablePercent:100-usedPercent,resetsAt:RESET}]});
function sample(){
  const runs=[run('a',0,10),run('b',70,80,{on:'pr',number:8,work:'review',ok:false})],readings=[reading(0,10),reading(10,14),reading(70,14),reading(80,20)];
  const projects=[{repo:'acme/game',otherPullRequests:[],issues:[{number:7,title:BAD,url:'https://github.com/acme/game/issues/7',state:'in-review',pullRequests:[{number:8}]}]}];
  const accounts=[{agent:'claude',plan:'pro',readAt:new Date(NOON).toISOString(),windows:[{minutes:300,availablePercent:80,resetsAt:new Date(RESET).toISOString()}]}];
  return pageData({projects,accounts,runs,readings,shares:estimate(runs,readings)},NOON+2*HOUR);
}
const near=(a,b)=>assert.ok(Math.abs(a-b)<.01,a+' is not '+b);

function get(url,{path=new URL(url).pathname,host,method}={}){
  const {hostname,port}=new URL(url);
  return new Promise((done,fail)=>request({hostname,port,path,method,headers:host?{host}:{}},response=>{
    let body='';response.setEncoding('utf8').on('data',part=>{body+=part;}).on('end',()=>done({status:response.statusCode,headers:response.headers,body}));
  }).on('error',fail).end());
}
// Follows the changes as a page does.
function follow(url){
  const seen=[],page=request(url+'events',response=>{
    let text='';
    response.setEncoding('utf8').on('data',part=>{
      text+=part;
      for(let at;(at=text.indexOf('\n\n'))>=0;text=text.slice(at+2)){
        const [,event,data]=/^event: (\w+)\ndata: (.*)$/.exec(text.slice(0,at));
        seen.push([event,JSON.parse(data)]);
      }
    }).on('error',()=>{});
  });
  page.on('error',()=>{}).end();
  return {seen,stop:()=>page.destroy(),async until(count){
    for(let i=0;i<200&&seen.length<count;i++)await wait(10);
    assert.equal(seen.length,count);
    return seen.at(-1);
  }};
}
async function open(t,options={}){
  const server=await serve({every:20,read:()=>({}),work:()=>({}),changed:()=>'',...options});
  t.after(()=>server.close());
  return server;
}

test('the server gives only the files of the page, to who knows the key and this address',async t=>{
  const {url}=await open(t),{port,pathname}=new URL(url),page=await get(url);
  assert.equal(page.status,200);assert.match(page.headers['content-type'],/^text\/html/);assert.equal(page.headers['referrer-policy'],'no-referrer');
  assert.match(page.headers['content-security-policy'],/default-src 'none'; script-src 'self' 'sha256-[\w+/=]{44}'; style-src 'self'; connect-src 'self'/);
  assert.equal(page.headers['access-control-allow-origin'],undefined);
  for(const path of ['/','/wrong-key/','/wrong-key/events','/events',pathname.slice(0,-1),pathname+'missing.js',pathname+'../package.json',pathname+'%2e%2e/package.json',pathname+'lib/marked.js',pathname+'tabs/'])
    assert.equal((await get(url,{path})).status,404,path);
  for(const host of ['evil.example','localhost:'+port,'evil.example:'+port])assert.equal((await get(url,{host})).status,403,host);
  assert.equal((await get(url,{method:'POST'})).status,405);
  assert.notEqual((await open(t)).url.split('/')[3],url.split('/')[3]);
});

test('every file of the page is served, and every import in them is one of these files',async t=>{
  const {url}=await open(t),root=fileURLToPath(new URL('../web/',import.meta.url));
  const files=readdirSync(root,{recursive:true}).filter(name=>/\.\w+$/.test(name)),[,map]=/importmap">(.*?)<\/script>/.exec(readFileSync(join(root,'index.html'),'utf8'));
  const packages=JSON.parse(map).imports;
  assert.ok(files.length>10);
  for(const name of files){
    const {status,body}=await get(url+name);
    assert.equal(status,200,name);
    for(const [,from] of body.matchAll(/^import .*?from '(.+?)';$/gm))
      assert.equal((await get(new URL(packages[from]?packages[from].slice(2):from,packages[from]?url:url+name).href)).status,200,name+' imports '+from);
  }
  assert.equal(fileFor('../src/usage.mjs'),null);assert.equal(fileFor('constructor'),null);assert.equal(fileFor('.hidden.js'),null);
});

test('a page gets everything when it opens, then only what changes, and hears when the server closes',async t=>{
  let version='1',jobs=1,reads=0,broken=false;
  const server=await open(t,{changed:()=>version,read:()=>{reads++;if(broken)throw Error('damaged');return {version};},work:()=>({jobs})});
  await wait(60);assert.equal(reads,0,'nothing is read without a page');
  const page=follow(server.url);t.after(page.stop);
  await page.until(2);assert.deepEqual(page.seen,[['usage',{data:{version:'1'}}],['work',{jobs:1}]]);
  await wait(80);assert.equal(page.seen.length,2);assert.equal(reads,1);
  jobs=2;assert.deepEqual(await page.until(3),['work',{jobs:2}]);
  version='2';assert.deepEqual(await page.until(4),['usage',{data:{version:'2'}}]);
  broken=true;version='3';assert.deepEqual(await page.until(5),['usage',{data:{version:'2'},failed:true}]);
  broken=false;assert.deepEqual(await page.until(6),['usage',{data:{version:'3'}}]);
  const other=follow(server.url);await other.until(2);
  await server.close();
  assert.deepEqual(await page.until(7),['end',null]);assert.deepEqual(await other.until(3),['end',null]);
});

test('a new run in the records reaches the page',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'bv-page-')),before=process.env.DISPATCH_STATE_DIR;
  process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;rmSync(dir,{recursive:true,force:true});});
  const now=Date.now(),file=join(dir,'usage','runs-'+new Date(now).toISOString().slice(0,7)+'.jsonl'),line=id=>JSON.stringify({...run(id,0,1),started:now-2,ended:now-1})+'\n';
  mkdirSync(join(dir,'usage'));writeFileSync(file,line('a'));
  const server=await serve({every:20});t.after(()=>server.close());
  const page=follow(server.url);t.after(page.stop);
  await page.until(2);assert.deepEqual(page.seen[0][1].data.runs.map(item=>item.id),['a']);
  assert.deepEqual(page.seen[1],['work',{errors:[],console:false,running:[]}]);
  appendFileSync(file,line('b'));
  assert.deepEqual((await page.until(3))[1].data.runs.map(item=>item.id),['a','b']);
});

test('a console opens the page again on the same server, and tries again after a failure',async()=>{
  const opened=[],open=url=>opened.push(url);let started=0;
  await assert.rejects(openUsage({start:async()=>{throw Error('no port');},open}),/no port/);assert.equal(usageOpen(),false);
  const start=async()=>({url:'http://127.0.0.1:'+ ++started+'/key/',async close(){}});
  await Promise.all([openUsage({start,open}),openUsage({start,open})]);await openUsage({start,open});
  assert.equal(started,1);assert.deepEqual(opened,Array(3).fill('http://127.0.0.1:1/key/'));assert.equal(usageOpen(),true);
});

test('the running work has its title and no more than the page shows',()=>{
  const work=workNow({errors:[],consoles:[{open:false},{open:true}],titleOf:item=>'Title of '+item.number,running:[{repo:'acme/game',on:'issue',number:7,agent:'claude',started:1,step:'Tests',turn:{container:'x'},inLine:'the next free slot'}]});
  assert.deepEqual(work,{errors:[],console:true,running:[{repo:'acme/game',on:'issue',number:7,agent:'claude',started:1,step:'Tests',inLine:true,title:'Title of 7'}]});
});

test('the use of a run goes to the hours when it worked, and to its issue',()=>{
  const usage=lookup(sample()),hours=usage.hoursOf('claude');
  near(hours.get(NOON).total,4);near(hours.get(NOON+HOUR).total,6);
  const {series}=tasksOfDay([...hours.values()],usage.label);
  assert.equal(series.length,1);assert.equal(series[0].text,'#7 '+BAD);near(series[0].value,10);
  const filters={range:30,who:'all',state:'all',repo:'all',text:'',sort:'last',down:true},[row]=taskRows(usage,filters,NOON+2*HOUR);
  assert.equal(row.count,2);assert.equal(row.failed,1);near(row.parts.Development,4);near(row.parts.Review,6);
  assert.equal(taskRows(usage,{...filters,text:'#8'},NOON).length,1);assert.equal(taskRows(usage,{...filters,state:'merged'},NOON).length,0);
});

test('the use of a period is split by what it was for, and a discussion gets what rose beside it',()=>{
  const at=(from,to,more)=>({from:NOON+from*MINUTE,to:NOON+to*MINUTE,runs:{},outside:0,unknown:0,...more}),runs=[run('a',0,10),run('b',20,30,{work:'review'}),run('c',40,50,{work:'discussion',tokens:null}),run('d',60,70,{agent:'codex',work:'draft'})];
  const day=24*60,pieces=[at(-3*day,-3*day+10,{outside:50}),at(0,10,{runs:{a:4}}),at(20,30,{runs:{b:3},outside:1}),at(40,50,{unknown:2}),at(80,90,{unknown:5})];
  const usage=lookup({tasks:{},accounts:[],runs,windows:{claude:[{window:300,points:[],pieces}],codex:[{window:300,points:[],pieces:[at(60,70,{runs:{d:5}})]}],copilot:[{window:'month',points:[],pieces:[at(0,1,{outside:900})]}]}});
  const now=NOON+2*HOUR,of=(who,days)=>Object.fromEntries(spending(usage,who,days,now).parts.map(part=>[part.key,part.value]));
  assert.deepEqual(of('claude',1),{development:4,review:3,discussion:2,outside:6});
  assert.deepEqual(of('all',7),{development:4,review:3,discussion:2,preparation:5,outside:56});
  assert.deepEqual(of('copilot',1),{outside:900});
  const {total,parts}=spending(usage,'all',1,now);near(total,20);near(parts.reduce((sum,part)=>sum+part.share,0),1);assert.deepEqual(parts.at(-1).by,{claude:6});
  assert.deepEqual(spending(usage,'claude',1,now+3*day*MINUTE),{agents:['claude'],total:0,parts:[]});
});

test('the line of a window starts again at its reset',()=>{
  const same=value=>value,points=[[10,20,50],[40,60,50],[70,10,350]];
  assert.deepEqual(windowLine({points,window:300/60000,start:0,end:100,x:same,y:same}),{line:'M10 20L10 20L40 60L50 60L50 0L70 10',area:'M10 20L10 20L40 60L50 60L50 0L70 10L70 0L10 0Z',resets:[50]});
  assert.equal(windowLine({points,window:300,start:400,end:500,x:same,y:same}),null);
});

test('every tab draws, with titles as text, and an hour opens its runs',async t=>{
  const root=fakePage(t,node=>render(null,node)),usage={data:sample()},now=NOON+2*HOUR;
  const work={errors:[],console:true,running:[{repo:'acme/game',on:'issue',number:7,agent:'claude',started:now-65000,step:'Tests',title:BAD}]};
  const draw=async live=>{render(html`<${Page} live=${live} now=${now} />`,root);await wait(5);},live={state:'live',usage,work};
  const button=text=>root.all(node=>node.localName==='button'&&node.textContent.startsWith(text))[0],press=async node=>{node.press();await wait(5);};
  await draw({state:'opening'});assert.match(root.textContent,/Reading the records/);
  await draw(live);
  assert.match(root.textContent,/Live.*80% left, 5 h.*Claude #7 · Tests/);assert.doesNotMatch(root.textContent,/Issues console is closed/);
  for(const {id,text} of TABS){
    await press(button(text));
    assert.equal(root.all(node=>node.getAttribute('aria-selected')==='true')[0].getAttribute('id'),'tab-'+id);
    assert.equal(root.all(node=>node.getAttribute('class')?.includes('panel')).length,1,id);
    assert.equal(root.all(node=>node.localName==='script').length,0);
    if(!['month','spent'].includes(id))assert.ok(root.textContent.includes('#7 '+BAD),id);
  }
  await press(button('Day'));await press(root.all(node=>node.getAttribute('class')==='mini')[0]);
  assert.match(root.textContent,/What it was forShare.*Development40%0\.0.*Review60%/);await press(button('30 days'));assert.match(root.textContent,/30 d/);
  await press(button('By task'));
  await press(button('▸ #7'));assert.match(root.textContent,/Review on PR #8 · failed/);
  await press(button('Day'));await press(button('Table'));assert.match(root.textContent,/12:004\.0%4\.0%13:006\.0%6\.0%/);
  await press(button('Table'));await press(root.all(node=>node.localName==='rect').at(13));
  assert.match(root.textContent,/Runs of Sat, Dec 26 from 13:00 to 14:00/);assert.equal(root.all(node=>node.localName==='tr').length,2);
  await draw({...live,work:{errors:[],console:false,running:[]}});assert.match(root.textContent,/Issues console is closed.*Nothing/);
  await draw({...live,state:'closed',closedAt:now});assert.match(root.textContent,/Not live since 14:00\. Press u in the Issues console/);
  await draw({state:'live',usage:{data:pageData({projects:[],accounts:[],runs:[],readings:[],shares:estimate([],[])},now)}});assert.match(root.textContent,/Nothing is recorded yet/);
});
