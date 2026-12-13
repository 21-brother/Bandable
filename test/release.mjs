import assert from 'node:assert/strict';
import {releaseTag} from '../tools/release-tag.mjs';
const check=(CNB_BRANCH,CNB_EVENT='tag_push')=>releaseTag({CNB_BRANCH,CNB_EVENT});
for(const tag of ['v0.5.1','v1.0.0','v12.34.56'])assert.equal(check(tag),tag);
for(const branch of [undefined,'master','v1.2','1.2.3','v01.2.3','v1.2.3-rc.1','v1.2.3+test','v1.2.3.4','v1.2.3/foo','v1.2.3;echo bad']){
  assert.throws(()=>check(branch),/tag_push/);
}
for(const event of ['push','pull_request','api','tag.delete',''])assert.throws(()=>check('v1.2.3',event),/tag_push/);
console.log('Release tag and event checks passed.');
