// Why the work on an issue or a pull request stopped: the exact step, the kind of
// cause and what is needed to fix it. Everything comes from the saved workflow, so
// it also explains work that stopped before this file existed.
import {findingText,outbound} from './duet-actions.mjs';
import {agentName} from './agent-adapters.mjs';
import {limitText,resetText,resumesItself} from './agent-end.mjs';
import {lastStep,outcome} from './issue-status.mjs';
import {lastCheck,STEPS} from './pr-checks.mjs';
import {pendingText} from './approvals.mjs';
import {diagnostic} from './pr-log.mjs';
import {systemText} from './system-failure.mjs';

const LIMIT={tests:10,output:12,findings:20,line:240};
const count=(n,word)=>n+' '+word+(n===1?'':'s');
const cut=(text,size=LIMIT.line)=>text.length>size?text.slice(0,size)+'…':text;
const unique=(list,limit)=>[...new Set(list)].slice(0,limit);
// Colors, also after clean() replaced their first character with a space, and the
// folder of the isolated test container.
const plain=log=>String(log||'').replace(/[\x1b ]?\[(?:\d{1,3}(?:;\d{1,3})*)?m/g,'').replaceAll('/tmp/project/','');

const NAMES=[
  /^\s*not ok \d+ - (.+?)(?: # .*)?$/,              // TAP, node:test in a pipe
  /^\s*✖ (?!failing tests:|\d+ problems? \()(.+?)(?:\s*\([\d.]+ ?ms\))?$/, // node:test
  /^\s*(?:FAIL|×)\s{1,3}(\S.*?)(?: \d+ ?ms)?$/,      // Vitest and Jest
  /^\s*● (?!Console$)(.+)$/,                       // Jest
  /^\s+\d+\) (\S.+?):?$/,                          // Mocha and Playwright
  /^FAILED (\S+::.+?)(?: - .*)?$/,                 // pytest
  /^(\S+\.[cm]?[jt]sx?(?:\(\d+,\d+\)|:\d+:\d+)(?::| -) error TS\d+: .+)$/ // TypeScript
];
const ERROR=/\b[A-Z]?\w*Error\b(?: \[\w+\])?:|^\s*error:\s*['"]|^\s*(?:Expected|Received|expected|actual)\b.*:|^\S+:\d+:\d+ error |^(?:src|tests?|lib)\/\S+:\d+/;
const PROBLEM=/error|fail|denied|cannot|could not|not found|no such|unavailable|no space|timed? ?out|refused|missing/i;
// How many tests failed, as each runner sums it up: node:test, Vitest and Jest, Mocha, pytest.
const TOTAL=[/^\s*[#ℹ] fail (\d+)$/,/^\s*Tests:? .*?\b(\d+) failed\b/,/^\s*(\d+) failing\b/,/^=+ .*?\b(\d+) failed\b.* =+$/];
const NOISE=/^\s*(?:npm (?:notice|error (?:Lifecycle|code \d|path|workspace|location|command|A complete log|$))|at |[>│⎯─\s]*$|# )/;

// What a failed run of the project's checks says: which npm script failed, the
// names of the failed tests and the lines with the errors. The rest stays out.
// npm shows "> project@1.0.0 test" and then "> the command".
export function testFailures(log){
  // The comparison of the existing tests stopped the work before they ran.
  const guard=/^Test guard: (\d+) /.exec(plain(log));
  if(guard)return {failed:Number(guard[1]),guard:true,tests:unique(plain(log).split('\n').flatMap(line=>/^✖ (.+)/.exec(line)?.[1]||[]).map(line=>cut(line)),LIMIT.tests),output:[]};
  const lines=plain(log).split('\n'),scripts=lines.flatMap((line,i)=>!lines[i-1]?.startsWith('> ')&&/^> (?:\S+@\S+ )?([\w:.-]+)\s*$/.exec(line)?.[1]||[]);
  let file='';
  const named=lines.flatMap((line,i)=>{
    for(const pattern of NAMES){
      const name=pattern.exec(line)?.[1].trim();
      // Mocha puts the group on one line and the test on the next.
      if(name)return [cut(/^\s+\d+\) /.test(line)&&/^\s+\S.*:$/.test(lines[i+1]||'')&&!line.endsWith(':')?name+' > '+lines[i+1].trim().slice(0,-1):name)];
    }
    // ESLint puts the file on a line above its problems.
    if(/^\S+\.\w+$/.test(line))file=line;
    else if(file&&/^\s*\d+:\d+\s+error\s/.test(line))lines[i]=file+':'+line.trim().replace(/\s+/g,' ');
    return [];
  });
  // The same test can appear alone, inside its group, and as the file that has it.
  const tests=[...new Set(named)].filter((name,i,all)=>!all.some(other=>other!==name&&(other.endsWith(' > '+name)||other.endsWith(' › '+name)||/^\S+\.\w+$/.test(name))));
  const total=lines.flatMap(line=>{for(const pattern of TOTAL){const n=pattern.exec(line)?.[1];if(n)return [Number(n)];}return [];}).at(-1);
  const tidy=list=>unique(list.map(line=>cut(line.trim())).filter(line=>line&&!tests.includes(line)),LIMIT.output);
  let output=tidy(lines.filter(line=>ERROR.test(line)&&!NOISE.test(line)));
  // Without a format we know, the last lines that mention a problem, or just the last ones.
  if(!output.length&&!tests.length){
    const text=lines.filter(line=>line.trim()&&!NOISE.test(line)),bad=text.filter(line=>PROBLEM.test(line));
    output=tidy((bad.length?bad:text).slice(-6));
  }
  return {script:scripts.at(-1),failed:total||tests.length,tests:unique(tests,LIMIT.tests),output};
}

const lines=reason=>String(reason||'').replace(/^Workflow stopped: /,'').split('\n').map(line=>line.replace(/\s+/g,' ').trim()).filter(Boolean);
// The line that says what went wrong. Tool output often comes before it.
export function keyLine(reason){
  const all=lines(reason);
  return cut((all.length>1&&all.find(line=>PROBLEM.test(line)&&!/^npm error code \d/.test(line))||all[0]||'').replace(/\.$/,''));
}

const FINDINGS={privacy:'privacy',security:'security',secrets:'security',dependencies:'dependencies',diverged:'diverged'};
const seen=new Map();
// The log of a check never changes, and the consoles ask several times a second.
function checked(run){
  const id=run.sha+'·'+run.result+'·'+run.log?.length+'·'+String(run.log).slice(-200);
  if(!seen.has(id)){if(seen.size>99)seen.clear();seen.set(id,testFailures(run.log));}
  return seen.get(id);
}
// The names of the failed tests of one saved run, or the end of its output.
export const runSummary=run=>{const {tests}=run.result==='Failed'?checked(run):{tests:[]};return tests.length?tests.map(name=>diagnostic(name)).join(' · ').slice(0,300):diagnostic(run.log).slice(-500);};
// Returns null while nothing stopped. cause is one of: usage-limit, tests, environment, agent,
// no-submission, interrupted, limit, push-size, error, or the kind of the pending decision.
export function explain(state={},head){
  const check=lastCheck(state,head),waits=Boolean(state.pending);
  if(check&&!waits)return check.result==='passed'?null:explainCheck(check);
  const end=outcome(state);
  if(!['failed','needs-you','interrupted','decision','resume'].includes(end))return null;
  const run=(state.history||[]).at(-1),reason=state.reason||'',pending=state.pending,step=check?.step||lastStep(state);
  const cause=pending&&FINDINGS[pending.kind]||(end==='interrupted'?'interrupted':state.limit?'usage-limit':
    /^Verification failed three times/.test(reason)?'tests':/^Agent stopped without submitting/.test(reason)?'no-submission':/^Agent exited/.test(reason)?'agent':
    /^\w+ automatic review rework/.test(reason)?'limit':TOO_LARGE.test(reason)?'push-size':run?.result==='Infrastructure'&&/^Verification/.test(step)?'environment':'error');
  // An agent that stopped during a repair still has the failed tests to fix.
  const failed=run?.result==='Failed'&&state.repair?{...checked(run),attempts:state.failures,commit:run.sha}:null;
  return {outcome:end,step,cause,reason:/^Decision saved/.test(reason)?'':reason,updated:state.updated,checks:failed,pending,limit:cause==='usage-limit'?state.limit:undefined,system:pending?undefined:state.system};
}
const RUNS='Running tests',TOO_LARGE=/^Push too large: /;
// A step of the update of a pull request.
function explainCheck({step,sha,updated,result,phase,log,limit,system,reason=''}){
  const tests=step===STEPS.tests,ran=phase===RUNS,at=phase?' Its last activity was "'+phase+'".':'';
  const checks=tests&&log!==undefined?{...testFailures(log),commit:sha}:null;
  const say=result==='failed'?checks?'':'The tests failed, but this run did not save which ones. Run the checks again to see them.':
    result==='unknown'?'There is no record of how this step ended. It did not start, or it was cut off.':
    result==='running'?(tests?ran?'The tests started, but were cut off before they ended.':'The tests never started.'+at:'This step was cut off.'+at)+' The console closed or its process stopped.':
    (tests?ran?'The tests started, but did not finish. ':'The tests never started. ':'')+(checks?lines(reason)[0]||'':reason);
  return {outcome:limit?'needs-you':['running','unknown'].includes(result)?'interrupted':'failed',step,
    cause:limit?'usage-limit':result==='failed'?'tests':result==='error'?tests?'environment':TOO_LARGE.test(reason)?'push-size':'error':'interrupted',reason:say,updated,checks,limit,system};
}
const testLine=({failed,script,attempts,guard})=>(guard?count(failed,'change')+' to the existing tests without a reason':failed?count(failed,script&&/type|lint|tsc/.test(script)?'problem':'test')+' failed':'The checks failed')+(script?' in npm run '+script:'')+(attempts>1?', after '+attempts+' attempts':'');

// One line for the issue list.
export function causeLine(state){
  const why=explain(state);
  if(!why)return '';
  if(why.system)return systemText(why.system);
  return why.cause==='tests'&&why.checks?[testLine(why.checks),why.checks.tests[0]||why.checks.output[0]].filter(Boolean).map(text=>diagnostic(text)).join(' · '):keyLine(why.reason);
}
// The section of the flow. It stays on your screen, so only keys and passwords are
// replaced. Names and addresses stay readable.
export function failureLines(state,head){
  const why=explain(state,head);
  if(!why)return [];
  const {checks,pending}=why,open=pending&&!state.decision,all=lines(why.reason);
  return ['Stopped at  '+(why.step||'the start'),
    ...(why.system?[systemText(why.system),...(why.system.skipped?['  '+why.system.skipped+', so it does not count.']:[])]:[]),
    ...(open?[pendingText(pending)+' · press U.']:[]),
    ...(why.limit?['Cause  '+limitText(why.limit)+' · '+resetText(why.limit),'  The account is shared with your other '+agentName(why.limit.provider)+' sessions. The work is kept.']:why.cause==='tests'&&checks?[]:all.slice(0,8).map(line=>'Cause  '+line).map((line,i)=>i?line.replace('Cause','     '):line)),
    ...(checks?[(why.cause==='tests'?'Cause  ':why.cause==='environment'?'Output  ':'Still to fix  ')+(why.cause==='environment'&&!checks.failed?'':testLine(checks)),...checks.tests.map(name=>'  ✗ '+name),...(checks.failed>checks.tests.length?['  … and '+(checks.failed-checks.tests.length)+' more']:[]),...checks.output.map(line=>'    '+line)]:[])].map(line=>diagnostic(line));
}

// The tests you or Duet started on the commit that is on GitHub. See testRun().
function manualTests(run){
  return run?explainCheck({step:STEPS.tests,sha:run.sha,updated:run.time,phase:run.phase,reason:run.reason,log:run.log,result:run.result==='failed'&&run.code===124?'error':run.result}):null;
}

// What Claude Duet gets when it asks. Every text goes through outbound().
export function failureRecord({on,number,state,auto=false,head,tested}){
  const why=explain(state,head)||manualTests(tested);
  if(!why)return null;
  const {checks,pending}=why,findings=pending&&pending.kind!=='diverged'?pending.items:[];
  return {on,number,outcome:why.outcome,step:outbound(why.step)||undefined,cause:why.cause,at:Number.isFinite(why.updated)?new Date(why.updated).toISOString():undefined,
    message:why.cause==='tests'&&checks?undefined:cut(outbound(lines(why.reason).slice(0,8).join(' / ')),600)||undefined,
    ...(why.limit?{limit:{agent:why.limit.provider,window:why.limit.window&&outbound(why.limit.window),resetsAt:why.limit.resetsAt?new Date(why.limit.resetsAt).toISOString():undefined,resumesByItself:resumesItself(state,auto)}}:{}),
    ...(checks?{checks:{commit:/^[0-9a-f]{40}$/.test(checks.commit)?checks.commit.slice(0,10):undefined,attempts:checks.attempts,script:checks.script&&outbound(checks.script),failed:checks.failed||undefined,testChanges:checks.guard,tests:checks.tests.map(outbound),output:checks.output.map(outbound)}}:{}),
    ...(findings.length?{findings:findings.slice(0,LIMIT.findings).map(item=>{try{return outbound(findingText(pending.kind,item));}catch{return 'See the console.';}}),
      ...(findings.length>LIMIT.findings?{moreFindings:findings.length-LIMIT.findings}:{})}:{})};
}
// input is what a console gives to consolePart.
export const failures=({issues=[],pulls=[],auto,paused})=>[...issues.map(({number,state,running,paused:aside})=>!running&&failureRecord({on:'issue',number,state,auto:auto&&!paused&&!aside})),
  ...pulls.map(({pr,state,running,tested})=>!running&&failureRecord({on:'pr',number:pr.number,state,tested,head:pr.headRefOid}))].filter(Boolean);
