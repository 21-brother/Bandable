const el=id=>document.getElementById(id);
const MB=1048576;
function sizeLabel(n){
  if(n<1024)return n+' B';
  if(n<MB)return (n/1024).toFixed(1)+' KB';
  return (n/MB).toFixed(2)+' MB';
}
export const cloudUsage=space=>sizeLabel(space.bytes||0)+' / '+space.quota/MB+' MB';
export const cloudBreakdown=space=>Number.isFinite(space.reviewBytes)?
  '原谱 '+sizeLabel(space.scoreBytes)+' · 精校 '+sizeLabel(space.reviewBytes):'';
export const tabs=['个人云谱','我的收藏','最近打开','我创建的歌单','我的标签'];
const tips=[
  '原谱与个人精校共用额度，含本人上传到乐队的原谱。收藏不占空间。',
  '加入多个歌单的曲谱只显示一次。',
  '仅保存在本机，清除网站数据后记录会消失。',
  '公开歌单只能包含在线谱库中的曲谱。',
  '点标签可跳到标记位置或恢复循环。标签仅自己可见。'
];
export function personalPanel({owner,login,upload,select}){
  const panel=el('personal-panel'),picker=el('cloud-pick'),status=el('upload-status');
  let running=false,previous;
  const symbols=['cloud','heart','history','list-music','bookmark'];
  for(const i of [1,3,4,0,2]){
    const label=tabs[i];
    const button=document.createElement('button'),icon=document.createElement('i');
    button.dataset.tab=i;icon.dataset.lucide=symbols[i];button.append(icon,label,document.createElement('small'));
    button.onclick=()=>select(i);
    el('personal-tabs').append(button);
  }
  const dialog=el('cloud-confirm'),send=el('cloud-send');
  function review(files){
    if(!owner())return login();
    if(running||!files.length)return;
    const user=owner();
    const size=files.reduce((n,f)=>n+f.size,0);
    el('cloud-summary').textContent=files.length+' 份原谱 · '+(size/MB).toFixed(2)+' MB';
    el('cloud-files').replaceChildren(...files.map(f=>{
      const li=document.createElement('li');
      li.textContent=f.name+' · '+(f.size/MB).toFixed(2)+' MB'+(f.size>12*MB?' · 超过单份上限':'');
      return li;
    }));
    send.onclick=()=>{
      dialog.close();
      if(user===owner())return start(files);
    };
    dialog.onclose=()=>{send.onclick=null;el('cloud-files').replaceChildren();};
    dialog.showModal();
  }
  async function start(files){
    if(!owner())return login();
    if(running||!files.length)return;
    const user=owner();
    running=true;el('upload-cloud').disabled=true;status.hidden=false;
    const errors=[];
    try{
      await upload(files,(n,error)=>{
        if(owner()!==user)return;
        if(error)errors.push(error);
        status.textContent='正在处理 '+n+' / '+files.length;
      });
      if(owner()===user)status.textContent='已处理 '+files.length+' 份，成功 '+(files.length-errors.length)+' 份。'+
        (errors.length?'\n'+errors.join('\n'):'相同文件只保存一份。');
    }catch(e){if(owner()===user)status.textContent=e.message;}
    finally{running=false;el('upload-cloud').disabled=false;}
  }
  el('upload-cloud').onclick=()=>owner()?picker.click():login();
  picker.onchange=()=>{const files=[...picker.files];picker.value='';review(files);};
  const target=el('library-content');
  target.ondragover=e=>{
    if(panel.hidden||!e.dataTransfer.types.includes('Files'))return;
    e.preventDefault();panel.classList.add('drop-ready');
  };
  target.ondragleave=e=>{if(!target.contains(e.relatedTarget))panel.classList.remove('drop-ready');};
  target.ondrop=e=>{
    if(panel.hidden)return;
    e.preventDefault();panel.classList.remove('drop-ready');review([...e.dataTransfer.files]);
  };
  return function draw(index,counts,space,markLimit){
    if(previous!==owner()){previous=owner();dialog.close();status.hidden=true;status.textContent='';}
    panel.hidden=index<0;
    if(panel.hidden)return;
    const used=space?.bytes||0,cap=space?.quota||0;
    el('space-used').textContent=owner()&&Number.isFinite(space?.quota)?cloudUsage(space):'';
    el('space-fill').max=Math.max(1,cap);el('space-fill').value=used;
    el('space-hint').textContent=!owner()?'登录后可跨设备同步':!Number.isFinite(space?.quota)?'正在读取容量':
      [cloudBreakdown(space),used>=cap?'已达额度，已有数据仍可使用':''].filter(Boolean).join(' · ');
    el('space-fill').classList.toggle('full',!!space&&used>=cap);
    el('personal-tip').textContent=index===4&&markLimit?
      '已用 '+counts[4].toLocaleString('zh-CN')+' / '+markLimit.toLocaleString('zh-CN')+' 个标签 · 不占云空间额度':tips[index];
    el('clear-recent').hidden=index!==2||!counts[2];
    el('cloud-storage').hidden=index!==0;
    status.hidden=status.hidden||index!==0;
    for(const b of el('personal-tabs').children){
      const i=Number(b.dataset.tab);
      b.setAttribute('aria-pressed',i===index);
      b.querySelector('small').textContent=i===1?'':counts[i];
    }
  };
}
