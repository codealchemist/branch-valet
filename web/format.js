// How dates, windows and amounts are written.
export const MINUTE=60000;
export const HOUR=60*MINUTE;

export const name=word=>word[0].toUpperCase()+word.slice(1);

export const clock=at=>new Date(at).toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export const date=at=>new Date(at).toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
export const stamp=at=>date(at)+' '+clock(at);
export const midnight=at=>new Date(at).setHours(0,0,0,0);
// By the calendar: a day with a time change does not have 24 hours.
export function addDays(at,days){
  const day=new Date(at);
  day.setDate(day.getDate()+days);
  return day.getTime();
}

export function windowName(window){
  if(window==='month')return 'Month';
  if(window===300)return '5 hours';
  if(window===10080)return 'Week';
  return window%1440?Math.round(window/60)+' hours':window/1440+' days';
}
export const short=window=>window===undefined?'usage':windowName(window).toLowerCase().replace(/s$/,'').replace(' ','-');

export function unit(value,window){
  if(window==='month')return Math.round(value).toLocaleString('en-US')+' credits';
  if(value>0&&value<.05)return '<0.1%';
  return (value>=99.95?Math.round(value):value.toFixed(1))+'%';
}
export function compact(value){
  if(value>=1e6)return (value/1e6).toFixed(value>=1e7?0:1)+'M';
  return value>=1e4?Math.round(value/1e3)+'K':value.toLocaleString('en-US');
}
export function duration(ms){
  const all=Math.max(1,Math.round(ms/MINUTE));
  return all<120?all+' min':Math.floor(all/60)+' h '+all%60+' min';
}
export function timer(ms){
  const all=Math.max(0,Math.floor(ms/1000)),two=value=>String(value).padStart(2,'0');
  const hours=Math.floor(all/3600);
  return (hours?hours+':':'')+two(Math.floor(all/60)%60)+':'+two(all%60);
}
