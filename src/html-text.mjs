// Remove HTML comments, including an unfinished comment through the end of the text.
export function stripHtmlComments(value){
  const text=String(value??'');let output='',at=0;
  while(at<text.length){
    const start=text.indexOf('<!--',at);
    if(start<0)return output+text.slice(at);
    output+=text.slice(at,start);
    const end=text.indexOf('-->',start+4);
    if(end<0)return output;
    at=end+3;
  }
  return output;
}
