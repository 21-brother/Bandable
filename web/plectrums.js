const el=id=>document.getElementById('pick-'+id);
const node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
const labels={grant:'平台发放',welcome:'初始拨片',approved:'投稿通过',favorite:'曲谱被收藏',unlisted:'投稿停止公开',relisted:'投稿恢复',
  published:'发布精校',withdrawn:'撤回精校',removed:'精校停止公开',restored:'精校恢复',like:'精校获赞',
  original:'下载原谱',arrangement:'下载当前难度'};

export function createWallet({owner,request,saveFile,login,preview}){
  const box=el('wallet'),items=el('entries'),more=el('more'),charge=el('charge'),pay=el('pay');
  let before,loading=0,account,attempt;
  function sync(uid,value){
    if(account!==uid){
      account=uid;
      box.close();charge.close();items.replaceChildren();loading++;
      el('menu').textContent=el('profile').textContent='';
    }
    if(uid&&Number.isInteger(value)){
      el('total').textContent=el('menu').textContent=el('profile').textContent=value;
    }
  }
  async function history(reset){
    const uid=owner(),n=++loading;
    if(!uid)return;
    more.hidden=true;
    if(reset){items.replaceChildren();before=undefined;box.showModal();}
    try{
      const result=await request('pick-history',{account:uid,before});
      if(uid!==owner()||n!==loading)return;
      sync(uid,result.balance);
      for(const row of result.items){
        const entry=node('div',''),label=node('span',labels[row.kind]);
        const value=node('b',(row.delta>0?'+':'')+row.delta);
        value.className=row.delta>0?'credit':'debit';
        if(row.title)label.append(node('strong',row.title));
        label.append(node('small',new Date(row.at).toLocaleString('zh-CN')));
        entry.append(label,value);items.append(entry);before=row.seq;
      }
      more.hidden=!result.more;
    }catch(e){if(uid===owner()&&n===loading)items.append(node('p',e.message));}
  }
  document.getElementById('my-picks').onclick=()=>history(true);
  more.onclick=()=>history(false);
  const paid=song=>!!song.catalog&&!preview(song);
  charge.onclose=()=>{if(!charge.open){attempt?.finish(false);attempt=null;}};
  async function save(song,format,blob,name){
    if(!paid(song)){saveFile(blob,name);return true;}
    const uid=owner();
    if(!uid){login();return false;}
    if(charge.open)return false;
    const id=song.catalogId||song.songId||song.id;
    const receipt=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
    const ref={id,account:uid,sha:song.sha,format,receipt};
    el('song').textContent=song.title+(format==='original'?' · 原谱':' · 当前难度');
    const status=el('balance');
    status.textContent='查询余额…';pay.disabled=true;pay.textContent='确认下载';
    const job={};
    const done=new Promise(resolve=>{job.finish=resolve;});
    attempt=job;charge.showModal();
    const active=()=>job===attempt&&charge.open&&owner()===uid;
    pay.onclick=async()=>{
      if(!active()||pay.disabled)return;
      pay.disabled=true;charge.inert=true;
      try{
        const {balance}=await request('pick-download',ref);
        if(!active())return;
        sync(uid,balance);
        saveFile(blob,name);
        job.finish(true);charge.close();
      }catch(e){
        if(active()){
          status.textContent=e.status?e.message:'未确认扣费结果，可在此重试，不重复扣费。';
          pay.disabled=!!e.status&&e.status<500;pay.textContent='重试下载';
        }
      }finally{charge.inert=false;}
    };
    try{
      const {balance}=await request('pick-history',{account:uid});
      if(active()){
        sync(uid,balance);
        status.textContent='余额 '+balance+' 拨片'+(balance<10?' · 拨片不足':' · 下载后剩余 '+(balance-10));
        pay.disabled=balance<10;
      }
    }catch(e){if(active())status.textContent=e.message;}
    return done;
  }
  return {sync,save,paid};
}
