// The connection with the local server. The browser opens it again by itself.
import {useEffect,useState} from 'preact/hooks';

export function useLive(){
  const [live,set]=useState({state:'opening'});
  useEffect(()=>{
    const source=new EventSource('./events'),add=change=>set(old=>({...old,...change}));
    const on=(event,change)=>source.addEventListener(event,message=>add(change(JSON.parse(message.data))));
    source.onopen=()=>add({state:'live'});
    source.onerror=()=>add({state:'lost'});
    on('usage',usage=>({usage}));
    on('work',work=>({work}));
    on('end',()=>{source.close();return {state:'closed',closedAt:Date.now()};});
    return ()=>source.close();
  },[]);
  return live;
}

export function useNow(every){
  const [now,set]=useState(Date.now);
  useEffect(()=>{
    const timer=setInterval(()=>set(Date.now()),every);
    return ()=>clearInterval(timer);
  },[every]);
  return now;
}
