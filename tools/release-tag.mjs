// CNB supplies the tag name as CNB_BRANCH for tag_push events.
export function releaseTag({CNB_EVENT,CNB_BRANCH}){
  if(CNB_EVENT!=='tag_push'||typeof CNB_BRANCH!=='string'||
      !/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(CNB_BRANCH)){
    throw Error('仅接受 tag_push 事件的正式版本标签，例如 v1.2.3');
  }
  return CNB_BRANCH;
}

if(import.meta.main)console.log('Release tag:',releaseTag(process.env));
