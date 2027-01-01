import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import {saveStoryDecision} from '../src/story-decision.mjs';

test('apply the decision in the working tree and preserve conflicting local edits',async t=>{
  const project=mkdtempSync(join(tmpdir(),'story-project-'));
  t.after(()=>rmSync(project,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:project,encoding:'utf8'}).trim();
  git('init','-q');
  const path='plans/my story.md',file=join(project,path),before='Unknown: Which assets?\n',after='Decision: Use the existing assets.\n';
  mkdirSync(join(project,'plans'));
  writeFileSync(file,before);
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.org','commit','-qm','Story');
  const options={project,repo:'test/stories',number:'1.1',commit:git('rev-parse','HEAD'),path,before,after};
  assert.match(await saveStoryDecision(options),/Updated plans/);
  assert.equal(readFileSync(file,'utf8'),after);
  writeFileSync(file,'Local edits\n');
  assert.match(await saveStoryDecision(options),/patch saved/);
  assert.equal(readFileSync(file,'utf8'),'Local edits\n');
});

test('each discussion adapter receives the story and returns the edited file',async()=>{
  const {draftAgent}=await import('../src/draft-agent.mjs');
  for(const provider of ['claude','codex','grok','ollama']){
    let edited=false;
    const commit='c'.repeat(40),row={number:'1.1',path:'plan/one.md',points:['Pick assets']};
    const agent=draftAgent('o/r',{
      state:async()=>({agent:'running',proxy:'running',auth:true}),
      checkout:async()=>{},schedule:async(kind,options,run)=>run({id:'test'}),
      run:async args=>{
        if(args.includes('rev-parse'))return commit+'\n';
        if(args.includes('node'))return edited?'Decision: Trees':'Unknown: Pick assets';
      },
      launch:async(command,args)=>{
        assert.equal(command,'docker');
        assert.ok(args.includes(provider));
        assert.match(args.at(-1),/bmad-agent-po.*1\.1.*plan\/one\.md.*Pick assets/);
        edited=true;
      }
    });
    assert.deepEqual(await agent.decideStory(provider,row,commit),{before:'Unknown: Pick assets',after:'Decision: Trees'});
  }
});
