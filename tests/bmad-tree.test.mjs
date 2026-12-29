import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseTree,frontmatter,parseToml,readTree} from '../src/bmad-tree.mjs';
import {listText,planOf} from '../src/stories.mjs';
import {storyIssue} from '../src/bmad-stories.mjs';

const plain=value=>JSON.parse(JSON.stringify(value));
const story=(id,{refined=true,more='',body='Do it.',type='story'}={})=>`---\nid: ${id}\ntype: ${type}\ntitle: Story ${id}\nrefined: ${refined}\n${more}---\n\n# Story ${id}\n\n${body}\n`;
const result=(id,status,more='')=>`---\nticket: ${id}\nstatus: ${status}\n${more}---\nNotes\n`;
const entries=(...ids)=>ids.map(id=>`[[entry]]\nid = ${id}\ntitle = "Story ${id}"\ndescription = "Short text."\n`).join('\n');
const tree=files=>{const list=Object.entries(files).map(([path,text])=>({path,text})),{root,files:own}=chooseTree(list.map(({path})=>path));return readTree(root,list.filter(({path})=>own.includes(path)));};
const states=found=>Object.fromEntries(found.epics.flatMap(epic=>epic.stories).map(item=>[item.number,item.state+(item.after?' '+item.after:'')]));
const E='_bmad-output/epic-pay',T=E+'/tickets/',spec='---\ntype: epic\ntitle: Payments\nrefined: true\n---\n# Payments\n';

test('tickets.toml is read, and what it cannot be is an error with its line',()=>{
  assert.deepEqual(plain(parseToml('# plan\nstatus = "open" # yes\n[[entry]]\nid = 1\ntitle = \'A "b"\'\nafter = [\n  1, "2.1", # both\n]\nhitl = true\n[[entry]]\nid = 0x\n'.replace('0x','2')+'text = """\nTwo\nlines\\u0021"""\nmeta = {a.b = 1}\n')),
    {status:'open',entry:[{id:1,title:'A "b"',after:[1,'2.1'],hitl:true},{id:2,text:'Two\nlines!',meta:{a:{b:1}}}]});
  assert.throws(()=>parseToml('a = 1\nb = nope'),/line 2: a value was expected/);assert.throws(()=>parseToml('a = 1\na = 2'),/line 2: "a" is there twice/);
  assert.throws(()=>parseToml('a = "x" y'),/line 1/);assert.throws(()=>parseToml('a = ["x"'),/list does not end/);
  assert.equal(parseToml('__proto__ = 1').__proto__,1);assert.equal({}.polluted,undefined);
  assert.deepEqual(frontmatter('---\na: "x: y" # no\nb: [1, \'two, 2\']\nc:\n  - one\n  - two\n---\nBody'),{data:{a:'x: y',b:['1','two, 2'],c:['one','two']},body:'Body'});
  assert.deepEqual(frontmatter('No start'),{data:{},body:'No start'});
});

test('an epic alone is epic 1, and its stories wait only for what they name',()=>{
  const files={[E+'/epic-pay.md']:spec,[T+'tickets.toml']:entries(1,2,3,4),[T+'story-a.md']:story(1),[T+'story-a-result.md']:result(1,'done'),[T+'story-b.md']:story(2),[T+'story-c.md']:story(3,{more:'after: [1, 2]\n'}),[T+'story-d.md']:story(4,{refined:false})};
  const found=tree(files);
  assert.deepEqual([found.kind,found.epics[0].epic,found.epics[0].title,found.problems],['epic','1','Payments',[]]);
  assert.deepEqual(states(found),{'1.1':'done','1.2':'ready','1.3':'waiting 1.2','1.4':'detail'});
  assert.deepEqual(found.epics[0].stories.map(item=>item.blockers),[[],[],['1.1','1.2'],[]]);
  assert.deepEqual(states(tree({...files,[T+'story-b-result.md']:result('story-b','in-progress')}))['1.2'],'progress');
  assert.equal(states(tree({...files,[T+'story-b-result.md']:result(2,'in-review')}))['1.3'],'ready','BMAD goes on after the review starts');
  assert.equal(states(tree({...files,[T+'story-b-result.md']:result(2,'dropped')}))['1.2'],undefined);
});

test('what a person has to look at is never ready',()=>{
  const one=(options,more={})=>{const item=tree({[E+'/epic-pay.md']:spec,[T+'tickets.toml']:entries(1),[T+'story-a.md']:story(1,options),...more}).epics[0].stories[0];return [item.state,item.problem];};
  assert.deepEqual(one({}),['ready','']);
  for(const [options,more,reason] of [[{body:'Text\n- Unknown: which bank?'},{},/open question: which bank/],[{},{[T+'story-a-result.md']:result(1,'blocked','blocked_reason: no key\n')},/blocked: no key/],
    [{},{[T+'story-a-result.md']:result(1,'odd')},/does not know its status "odd"/],[{},{[T+'story-z.md']:story(1)},/several files/],[{more:'after: [9]\n'},{},/not in the plan/],[{body:''},{},/no text/]]){
    const [state,problem]=one(options,more);assert.equal(state,'check');assert.match(problem,reason);
  }
  const {hitl,state}=tree({[E+'/epic-pay.md']:spec,[T+'tickets.toml']:entries(1),[T+'story-a.md']:story(1,{more:'hitl: true\n'})}).epics[0].stories[0];
  assert.deepEqual([hitl,state],[true,'ready'],'the labels of the issue say it, see storyRows()');
  const broken=tree({[E+'/epic-pay.md']:spec,[T+'tickets.toml']:'[[entry]\n',[T+'story-a.md']:story(1)});
  assert.match(broken.problems[0],/tickets\.toml cannot be read: line 1/);
});

test('an initiative has its epics, and an epic can wait for another one',()=>{
  const I='_bmad-output/initiative-shop',files={[I+'/initiative-shop.md']:'---\ntype: initiative\ntitle: Shop\nrefined: true\n---\n',
    [I+'/tickets/tickets.toml']:'[[epic]]\nid = 1\nslug = "epic-cart"\ntitle = "Cart"\n[[epic]]\nid = 2\nslug = "epic-pay"\ntitle = "Pay"\n',
    [I+'/tickets/epic-cart/epic-cart.md']:spec.replace('Payments','Cart'),[I+'/tickets/epic-cart/tickets/tickets.toml']:entries(1),[I+'/tickets/epic-cart/tickets/story-a.md']:story(1),
    [I+'/tickets/epic-pay/epic-pay.md']:spec.replace('refined','after: [epic-cart]\nrefined'),[I+'/tickets/epic-pay/tickets/tickets.toml']:entries(1),[I+'/tickets/epic-pay/tickets/story-b.md']:story(1)};
  assert.deepEqual(states(tree(files)),{'1.1':'ready','2.1':'waiting 1.1'});
  assert.deepEqual(states(tree({...files,[I+'/tickets/epic-cart/tickets/story-a-result.md']:result(1,'done')})),{'1.1':'done','2.1':'ready'});
  const noted={...files,[I+'/tickets/epic-pay/epic-pay.md']:spec,[I+'/tickets/tickets.toml']:files[I+'/tickets/tickets.toml']+'after = [{ epic = 1, needs = "the cart" }]\n'};
  assert.deepEqual(tree(noted).epics[1].stories[0].blockers,['epic 1'],'the list of epics says it too');
  assert.deepEqual(tree({[I+'/initiative-shop.md']:files[I+'/initiative-shop.md']}).epics,[],'nobody divided it yet');
});

test('several plans ask which one counts, and the setting says it',async()=>{
  const F='_bmad-output/epic-old',files={[E+'/epic-pay.md']:spec,[T+'tickets.toml']:entries(1),[T+'story-a.md']:story(1),[F+'/epic-old.md']:spec,[F+'/tickets/tickets.toml']:entries(1),'.archive/epic-x/epic-x.md':spec};
  const from={paths:Object.keys(files),read:async list=>list.map(path=>({path,text:files[path]}))};
  const both=await planOf(from);
  assert.match(both.problems[0],/several plans: _bmad-output\/epic-old, _bmad-output\/epic-pay/);assert.match(listText({repo:'o/r',commit:'abcdef1',...both}),/several plans/);
  const one=await planOf(from,{method:'bmad',epics:E});
  assert.deepEqual(states(one),{'1.1':'ready'});
  const text=storyIssue(one.epics[0].stories[0],{repo:'o/r',commit:'a'.repeat(40),epic:'Payments'});
  assert.ok(!text.problem);assert.match(text.body,/Do it\./);assert.ok(text.body.includes(T+'story-a.md'));
  assert.match(listText({repo:'o/r',commit:'abcdef1',plan:one.plan,epics:one.epics,problems:[]}),/"epics":"_bmad-output\/epic-pay"/);
});

test('the type of change comes from the story, then from its entry, and a bug is a fix',()=>{
  const entry=(id,more)=>`[[entry]]\nid = ${id}\ntitle = "S"\n${more}\n`;
  const [a,b,c,d]=tree({[E+'/epic-pay.md']:spec,[T+'tickets.toml']:entry(1,'change = "docs"')+entry(2,'change = "refactor"\nrelease = "patch"')+entry(3,'type = "bug"')+entry(4,''),
    [T+'story-a.md']:story(1,{more:'change: chore\n'}),[T+'story-b.md']:story(2),[T+'story-c.md']:story(3,{type:'bug'}),[T+'story-d.md']:story(4,{more:'change: big\n'})}).epics[0].stories;
  assert.deepEqual([a,b,c,d].map(item=>[item.change,item.release]),[['chore',''],['refactor','patch'],['fix',''],['','']]);
  assert.match(d.problem,/does not know its change "big"/);assert.equal(d.state,'check');
});
