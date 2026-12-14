const el=id=>document.getElementById(id);
let scriptReady;
function turnstile(){
  if(window.turnstile)return Promise.resolve(window.turnstile);
  return scriptReady??=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    const timeout=setTimeout(()=>script.onerror(),12000);
    script.onload=()=>{clearTimeout(timeout);resolve(window.turnstile);};
    script.onerror=()=>{
      clearTimeout(timeout);script.remove();scriptReady=null;
      reject(Error('验证组件加载失败，请重试'));
    };
    document.head.append(script);
  });
}

export function registrationForm(request){
  let epoch=0,challenge,widget,token='';
  const box=el('account-box'),check=el('signup-check'),submit=el('signup-submit');
  const input=el('captcha-code'),status=el('captcha-message'),retry=el('captcha-retry');
  const invite=el('signup-code'),notice=el('signup-notice'),inviter=el('signup-inviter');
  let policy={mode:'open'};
  function update(info){
    if(info)policy=info;
    const closed=policy.mode==='closed',invited=policy.mode==='invite';
    const active=!check.hidden;
    el('register').hidden=closed||active;
    el('register').textContent=invited?'凭邀请码注册':'注册新账号';
    notice.hidden=!closed&&!invited;
    notice.textContent=notice.hidden?'':policy.message||(closed?'暂时关闭注册，请稍后再试。':'目前仅限受邀用户注册，请向平台管理员获取邀请码。');
    el('signup-code-field').hidden=invite.disabled=!active||!invited;
    el('inviter-field').hidden=inviter.disabled=!active||!policy.referrals;
    if(inviter.disabled)inviter.value='';
    invite.required=!invite.disabled;
    if(invite.disabled)invite.value='';
    if(closed&&active)mode(false);
  }
  function clear(){
    epoch++;submit.disabled=true;challenge=null;token='';
    if(widget!==undefined)window.turnstile.remove(widget);
    widget=undefined;
    el('captcha-local').hidden=true;
    input.value='';input.disabled=true;input.required=false;
    el('captcha-image').removeAttribute('src');
  }
  async function reload(){
    clear();
    const current=epoch;
    status.textContent='正在获取验证码…';
    retry.hidden=true;
    try{
      const info=await request('captcha');
      if(current!==epoch)return;
      update(info.registration);
      if(policy.mode==='closed')return;
      challenge=info;
      if(info.type==='image'){
        el('captcha-image').src=info.image;
        el('captcha-local').hidden=false;
        input.disabled=false;input.required=true;
        status.textContent='3 分钟内有效，限用一次';
        retry.textContent='换一张';retry.hidden=false;submit.disabled=false;
        if(el('account-name').value&&el('account-password').value)input.focus();
      }else if(info.type==='turnstile'){
        const service=await turnstile();
        if(current!==epoch)return;
        const set=(msg,value='')=>{
          if(current!==epoch)return;
          token=value;submit.disabled=!value;status.textContent=msg;
        };
        retry.textContent='重新验证';retry.hidden=false;
        set('请完成人机验证');
        widget=service.render(el('captcha-widget'),{
          sitekey:info.siteKey,action:'register',size:'flexible',
          callback:value=>set('验证通过',value),
          'expired-callback':()=>set('验证已过期，请重试'),
          'error-callback':()=>set('验证失败，请重试')
        });
      }else throw Error('请升级飞牛后端后再注册');
    }catch(e){
      if(current!==epoch)return;
      status.textContent=/操作不存在|接口不存在|请先登录/.test(e.message)?'请升级飞牛后端至 0.6.0 或更新版本后再注册':e.message;
      retry.textContent='重试';retry.hidden=false;
    }
  }
  const nickname=el('signup-nickname');
  nickname.oninput=()=>{
    const value=nickname.value.trim();
    nickname.setCustomValidity(/[#＃]/u.test(value)?'只需填写昵称，编号由系统分配':'');
    el('nickname-preview').textContent=(value||'小林')+'#123456';
  };
  function mode(signup){
    clear();box.querySelector('.hub-error')?.remove();
    nickname.required=signup;
    el('nickname-field').hidden=nickname.disabled=!signup;
    el('account-name').placeholder=signup?'唯一，不公开显示':'请输入登录用户名';
    el('account-hint').textContent=signup?'用户名不能重复。昵称可以修改，不影响登录。':'使用用户名和密码登录。旧账号仍可用原登录名。';
    el('account-title').textContent=signup?'注册乐队有谱账号':'乐队有谱账号';
    el('login').hidden=el('login').disabled=el('register').hidden=signup;
    el('back-login').hidden=submit.hidden=check.hidden=!signup;
    el('account-password').autocomplete=signup?'new-password':'current-password';
    update();
    if(signup&&!check.hidden)reload();
  }
  el('register').onclick=()=>mode(true);
  el('back-login').onclick=()=>mode(false);
  retry.onclick=reload;
  box.addEventListener('close',()=>{mode(false);el('account-name').value='';el('account-password').value='';nickname.value='';nickname.oninput();});
  return {update,active:()=>!check.hidden,reload,answers(){
    if(!challenge||submit.disabled)throw Error('请先完成注册验证');
    const proof=challenge.type==='image'?{captchaId:challenge.id,captchaCode:input.value}:{turnstileToken:token};
    if(!invite.disabled)proof.signupCode=invite.value.trim();
    if(!inviter.disabled&&inviter.value.trim())proof.inviterUsername=inviter.value.trim();
    return proof;
  }};
}
