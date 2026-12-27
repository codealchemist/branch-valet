// The line of how a window fills between readings. It starts again at each reset.
// points: time, use and reset of each reading.
export function windowLine({points,window,start,end,x,y}){
  const resets=[],inside=at=>Math.min(end,Math.max(start,at));
  let line='',area='',from;
  const move=(command,at,value)=>{
    const step=command+x(at)+' '+y(value);
    line+=step;
    area+=step;
  };
  for(let i=0;i<points.length;i++){
    const [at,used,reset]=points[i],before=points[i-1];
    if(at<start)continue;
    if(before&&before[0]>end)break;
    // Codex gives a reset that moves a little between two readings of the same window.
    const isReset=before&&(at>=before[2]||reset-before[2]>600000);
    const between=time=>before[1]+(used-before[1])*(time-before[0])/(at-before[0]);
    if(from===undefined){
      from=inside(before?before[0]:at);
      move('M',from,!before?used:!isReset&&before[0]<start?between(start):before[1]);
    }
    if(isReset){
      const opened=window==='month'?before[2]:reset-window*60000,turn=inside(Math.min(at,Math.max(before[0],opened)));
      move('L',turn,before[1]);
      move('L',turn,0);
      resets.push(turn);
    }
    if(at<=end||!isReset)move('L',inside(at),at>end&&before?between(end):used);
    if(at>=end)break;
  }
  if(!line)return null;
  const last=inside(points.findLast(([at])=>at>=start&&at<=end)?.[0]??end),stop=points.some(([at])=>at>=end)?end:last;
  return {line,area:area+'L'+x(stop)+' '+y(0)+'L'+x(from)+' '+y(0)+'Z',resets};
}
