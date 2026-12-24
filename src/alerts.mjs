// Tells you that something waits for you: a sound, the terminal bell and a
// notification. Only the kind of stop and its number, since a notification can
// appear on a locked screen.
import {spawn} from 'node:child_process';

const SOUND='/System/Library/Sounds/Glass.aiff',TITLE='BranchValet needs you';
// These terminals show the notification themselves, under their own permission.
const OWN=['iTerm.app','ghostty','WezTerm'];
const plain=text=>text.replace(/[\x00-\x1f\x7f-\x9f]/g,' ');
export const throughTerminal=(env=process.env)=>OWN.includes(env.TERM_PROGRAM)&&!env.TMUX;

function quietly(command,args){
  const child=spawn(command,args,{stdio:'ignore',detached:true});
  child.on('error',()=>{});child.unref();
}
export function notify(text,{run=quietly,write=text=>process.stdout.write(text),env=process.env,platform=process.platform}={}){
  if(throughTerminal(env))write('\x1b]9;'+plain(TITLE+': '+text)+'\x07');
  // The text is an argument, never part of the script.
  else if(platform==='darwin')run('osascript',['-e','on run argv','-e','display notification (item 1 of argv) with title (item 2 of argv)','-e','end run',text,TITLE]);
}
export function playSound({run=quietly,platform=process.platform}={}){
  if(platform==='darwin')run('afplay',[SOUND]);
}
export function alertYou(text,{notification=true,sound=true}={},options={}){
  const write=options.write||(value=>process.stdout.write(value));
  // The bell also marks the terminal in the Dock, where its settings say so.
  write('\x07');
  if(sound)playSound(options);
  if(notification)notify(plain(text),{...options,write});
}
