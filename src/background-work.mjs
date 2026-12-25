// Updates and fixes of pull requests as background jobs, for the PR views of the
// Issues console. resumed is the job of a console that closed, see background.mjs.
import {readFileSync,rmSync} from 'node:fs';
import {levelEnv} from './agent-models.mjs';
import {startJob} from './background.mjs';
import {newLog} from './job-logs.mjs';
import {reworkCommand} from './pr-runtime.mjs';
import {haltLost} from './push-pipeline.mjs';
import {testRecord} from './test-labels.mjs';

const LOST='The process of this step ended without a result, for example because the computer restarted. ';
const read=file=>{try{return readFileSync(file,'utf8');}catch{return '';}};

export function consoleJobs(repo){
  return {
    // Keeps flow up to date and resolves once it is done or halted.
    async pipeline(flow,{resumed,started,changed}){
      const {pr}=flow,job=resumed||startJob({repo,on:'pr',number:pr.number,kind:'pipeline',provider:flow.p.provider,pr,flow},{flow});
      started(job);
      const take=status=>{if(status.flow){Object.assign(flow,status.flow,{pr});changed();}};
      job.watch(take);
      const {code}=await job.ended,{error,...status}=job.status();
      take(status);
      haltLost(flow,repo,code===null?LOST+(flow.step==='push'?'The push may have reached GitHub. Refresh and check the PR before you try again.':'Start it again from Review update, or with x for conflicts.'):error||'The update stopped without a result.');
      changed();
    },
    // Resolves to the end of the output, like rework() of pr-runtime.mjs.
    async rework(provider,pr,{resumed,claimed,started}){
      const {command,args}=resumed?{}:reworkCommand(provider,pr,{tested:claimed});
      const job=resumed||startJob({repo,on:'pr',number:pr.number,kind:'fix',provider,pr,claimed,logfile:newLog(repo,'pr'+pr.number,'fix',provider)+'.live'},{command,args},{env:levelEnv(pr.level)});
      started(job);
      // Your test report goes back only when this process ended, not with the console.
      if(claimed&&!resumed)testRecord(repo,pr.number).save({fix:{head:pr.headRefOid,at:Date.now(),pid:job.pid,state:'running'}});
      const {code,lost}=await job.ended;
      const output=read(job.logfile).replace(/\n\[Process ended · .*\]\s*$/,'').slice(-3000).trim();
      rmSync(job.logfile,{force:true});
      if(lost)throw Error(LOST+'Its commits, if any, are kept in the checkout.\n'+output);
      if(code!==0)throw Error('PR work exited '+code+'\n'+output);
      return output;
    }
  };
}
