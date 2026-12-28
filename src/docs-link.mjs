// Links to the documentation on GitHub, for what a screen cannot explain in a few lines. An
// installed copy opens the pages of its own version, whose tag the release creates.
import {spawn} from 'node:child_process';
import stringWidth from 'string-width';
import {REPOSITORY,VERSION,installed} from './updates.mjs';

// page is a file of docs/, also with a #section.
export const docsLink=(page,ours=installed())=>'https://github.com/'+REPOSITORY+'/blob/'+(ours?'v'+VERSION:'main')+'/docs/'+page;
// One line that a terminal can recognize as a link, or the key when it does not fit whole.
export function moreLine(page,width,label='More: '){
  const line=label+docsLink(page).split('#')[0];
  return stringWidth(line)<=width?line:label+'press m to open the page';
}
export const openLink=url=>void spawn('open',[url],{stdio:'ignore',detached:true}).on('error',()=>{}).unref();
