// Keeps the Mac awake while agents work, or while Auto Send has work it can start.
// Only idle sleep is held back: the screen still locks and turns off, and closing the
// lid, choosing Sleep or an empty battery still put the computer to sleep.
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';

const enabled=()=>JSON.parse(readFileSync(new URL('../tools/agent-sandbox/dispatcher.config.json',import.meta.url),'utf8')).keepAwake!==false;
export const GRACE=30*60000,LONGEST=6*3600000;

// set(needed) can be called often. It returns whether the Mac is being kept awake.
export function stayAwake({platform=process.platform,wanted=enabled(),run=spawn,pid=process.pid,say=()=>{}}={}){
  const usable=wanted&&platform==='darwin';
  let child=null,broken=false;
  return {
    set(needed){
      if(!usable||broken)return false;
      if(!needed){child?.kill();child=null;return false;}
      if(!child){
        // -w releases it when this process ends, also after a crash.
        const mine=child=run('/usr/bin/caffeinate',['-i','-w',String(pid)],{stdio:'ignore'});
        mine.on('error',error=>{if(child===mine)child=null;broken=true;say('The Mac can go to sleep while agents work: '+error.message);});
        mine.on('exit',()=>{if(child===mine)child=null;});
        mine.unref();
      }
      return true;
    }
  };
}

// Whether waiting work is a reason to stay awake. queue has {id, until}: until is when
// the usage limit of its agent resets, if it reached one. Work that does not start in
// GRACE is stuck on something else, such as a sign-in, and stops counting until the
// queue changes or an agent works again.
export function queueHold({now=Date.now}={}){
  let since=0,seen='';
  return (working,queue)=>{
    const time=now(),key=JSON.stringify(queue.map(({id,until})=>[id,until||0]));
    if(working||key!==seen){since=time;seen=key;}
    return queue.some(({until})=>until?until-time<=LONGEST:time-since<GRACE);
  };
}
