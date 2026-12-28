// The drawing of BranchValet, for the start menu and the first-time screen: a service bell
// with a branch on it, and the name. It lives in assets/branch-valet.txt.
import {readFileSync} from 'node:fs';
import stringWidth from 'string-width';
import {color} from './dashboard.mjs';

const art=readFileSync(new URL('../assets/branch-valet.txt',import.meta.url),'utf8').trimEnd().split('\n');
// A narrow terminal gets only the name, which is at the right of the last three lines.
const letters='═║╔╗╚╝╠╣╦╩',word=art.slice(-3),start=Math.min(...word.map(line=>line.search(RegExp('['+letters+']'))));
const versions=[art,word.map(line=>' '+line.slice(start))];
// The bell in yellow, its branch in green and the name in cyan.
const paint=line=>line.replace(/[▀▄█]+/g,text=>color(text,'33')).replace(/[●─│╮┴]+/g,text=>color(text,'32')).replace(/[═║╔╗╚╝╠╣╦╩]+(?: +[═║╔╗╚╝╠╣╦╩]+)*/g,text=>color(text,'1;36'));
// The largest version that fits whole, with an empty line below, or no lines.
export function banner(width,room=Infinity){
  const fits=versions.find(lines=>room>lines.length&&lines.every(line=>stringWidth(line)<width));
  return fits?[...fits.map(paint),'']:[];
}
