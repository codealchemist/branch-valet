import {useLayoutEffect,useRef,useState} from 'preact/hooks';

// The inner size of an element, and again each time that it changes.
export function useSize(){
  const box=useRef(),[size,set]=useState({width:0,height:0});
  useLayoutEffect(()=>{
    const measure=()=>{
      const {clientWidth:width,clientHeight:height}=box.current;
      set(old=>old.width===width&&old.height===height?old:{width,height});
    };
    const observer=new ResizeObserver(measure);
    observer.observe(box.current);
    measure();
    return ()=>observer.disconnect();
  },[]);
  return [box,size];
}
