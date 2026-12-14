const el=id=>document.getElementById(id);
const pitches='C C# D D# E F F# G G# A A# B'.split(' ');
export const pitchName=n=>pitches[n%12]+(Math.floor(n/12)-1);
export function parseStrings(text){
  const values=text.trim().split(/[\s,，]+/).map(name=>{
    const m=/^([a-g])([#b♯♭]?)(-?\d)$/i.exec(name);
    if(!m)return NaN;
    const pitch=pitches.indexOf(m[1].toUpperCase())+(m[2]?('#♯'.includes(m[2])?1:-1):0);
    return (+m[3]+1)*12+pitch;
  });
  if(!validSetup({strings:values,capo:0}))throw Error('请填写 4–8 根弦的音名与八度，例如 E2 A2 D3 G3 B3 E4');
  return values.reverse();
}
export function validSetup(s){
  return Array.isArray(s?.strings)&&s.strings.length>=4&&s.strings.length<=8&&
    s.strings.every(n=>Number.isInteger(n)&&n>=0&&n<=103)&&Number.isInteger(s.capo)&&s.capo>=0&&s.capo<=12;
}
const presets={'标准吉他':'E2 A2 D3 G3 B3 E4','Drop D':'D2 A2 D3 G3 B3 E4','降半音':'Eb2 Ab2 Db3 Gb3 Bb3 Eb4',
  'DADGAD':'D2 A2 D3 G3 A3 D4','开放 G':'D2 G2 D3 G3 B3 D4','七弦吉他':'B1 E2 A2 D3 G3 B3 E4',
  '四弦贝斯':'E1 A1 D2 G2','五弦贝斯':'B0 E1 A1 D2 G2','尤克里里':'G4 C4 E4 A4'};
export function instrument({apply,resize,position}){
  const panel=el('visual'),stage=el('v-stage'),scroller=el('v-scroll'),setup=el('instrument-box');
  let track,staff,indexed,preferred='strings',mode='strings',active=[],cells=new Map(),bars=[],roll=[],last=-1,capo=0,editing;
  const preset=el('preset'),strings=el('custom-strings');
  preset.add(new Option('自定义',''));
  for(const [k,v] of Object.entries(presets))preset.add(new Option(k+' · '+v,v));
  preset.onchange=()=>{if(preset.value)strings.value=preset.value;};
  strings.oninput=()=>preset.value='';
  el('v-setup').onclick=el('setup-current').onclick=()=>{
    if(!track||track.isPercussion)return;
    editing=track;
    const text=[...(staff?.tuning?.length?staff.tuning:[64,59,55,50,45,40])].reverse().map(pitchName).join(' ');
    const match=Object.values(presets).find(v=>parseStrings(v).join()===staff?.tuning?.join());
    preset.value=match||'';strings.value=match||text;
    el('capo').value=capo;
    setup.querySelector('.hub-error')?.remove();setup.showModal();
  };
  function change(s){
    if(editing!==track||!track)return setup.close();
    apply(track.index,s);
    setup.close();el('preferences').close();
    show(preferred='strings');
  }
  el('reset-strings').onclick=()=>change(null);
  el('instrument-form').onsubmit=e=>{
    e.preventDefault();
    try{change({strings:parseStrings(strings.value),capo:el('capo').valueAsNumber});}
    catch(e){
      setup.querySelector('.hub-error')?.remove();
      const p=document.createElement('p');p.textContent=e.message;p.className='hub-error';setup.append(p);
    }
  };
  function cell(key,text,cls){
    const c=document.createElement('div');
    c.className=cls;c.textContent=text;stage.append(c);cells.set(key,c);
    return c;
  }
  function paint(){
    cells.clear();stage.replaceChildren();active=[];roll=[];last=-1;
    const piano=mode==='piano';
    el('v-strings').setAttribute('aria-pressed',!piano);
    el('v-piano').setAttribute('aria-pressed',piano);
    el('v-notes').textContent='';
    el('v-info').textContent=!track?'请选择一个声部':track.isPercussion?'鼓轨不显示音高':track.name+'　'+(capo?'Capo '+capo+' · 和弦按法':'');
    stage.className=piano?'keys':'neck';
    stage.style.minWidth='';
    if(!track||track.isPercussion){bars=[];indexed=null;return;}
    if(indexed!==track)bars=track.staves[0].bars.map((_,i)=>track.staves.flatMap(s=>s.bars[i]?.voices.flatMap(v=>v.beats.filter(b=>b.notes.length))||[]));
    indexed=track;
    if(!piano&&staff){
      const count=24-capo;
      stage.style.setProperty('--frets',count+1);
      stage.style.minWidth=(count+1)*29+'px';
      for(const [j,n] of staff.tuning.entries()){
        for(let f=0;f<=count;f++){
          const c=cell((staff.tuning.length-j)+':'+f,f?'':pitchName(n+capo),'fret');
          c.dataset.fret=f;c.style.setProperty('--width',(1+j*.35)+'px');
        }
      }
      for(let f=0;f<=count;f++)cell('label'+f,f||'空弦',[3,5,7,9,12,15,17,19,21,24].includes(f)?'mark':'');
    }else if(piano){
      let low=60,high=72;
      for(const bar of bars)for(const b of bar)for(const n of b.notes){
        low=Math.min(low,n.realValue);high=Math.max(high,n.realValue);
      }
      const from=Math.max(0,Math.floor(low/12)*12),to=Math.min(127,Math.ceil((high+1)/12)*12);
      let whites=0;
      for(let i=from;i<=to;i++){
        const black=pitches[i%12].includes('#');
        const c=cell(i,i%12?'':pitchName(i),black?'black':'white');
        c.style.setProperty('--pos',whites-(black?.33:0));
        if(!black)whites++;
      }
      stage.style.setProperty('--whites',whites);stage.style.minWidth=whites*19+'px';
    }
    position();
  }
  function sync(index,offset){
    if(panel.hidden||!track||track.isPercussion)return;
    const beats=bars[index]||[];
    const notes=beats.filter(b=>b.playbackStart<=offset&&offset<b.playbackStart+b.playbackDuration).flatMap(b=>b.notes);
    const next=notes.map(n=>cells.get(mode==='piano'?n.realValue:n.string+':'+n.fret)).filter(Boolean);
    if(mode==='piano'){
      if(last!==index){
        for(const r of roll)r.remove();roll=[];last=index;
        for(const beat of beats)for(const n of beat.notes){
          const key=cells.get(n.realValue);
          if(!key)continue;
          const r=document.createElement('i');r.className='fall';
          r.style.setProperty('--pos',key.style.getPropertyValue('--pos'));
          r.style.height=Math.max(3,beat.playbackDuration/36)+'px';r.start=beat.playbackStart;stage.append(r);roll.push(r);
        }
      }
      for(const r of roll)r.style.bottom=54+(r.start-offset)/36+'px';
    }
    const names=notes.map(n=>{
      const missing=mode==='strings'&&!cells.has(n.string+':'+n.fret);
      return pitchName(n.realValue)+(missing?'（仅原谱）':'');
    }).join(' · ');
    if(el('v-notes').textContent!==names)el('v-notes').textContent=names;
    if(active.length===next.length&&active.every((v,i)=>next[i]===v))return;
    for(const c of active)c.classList.remove('sounding');
    active=next;
    for(const c of active)c.classList.add('sounding');
    const x=next[0]?.offsetLeft;
    if(x<scroller.scrollLeft||x>scroller.scrollLeft+scroller.clientWidth-28)scroller.scrollLeft=x-scroller.clientWidth/2;
  }
  function show(value){
    panel.hidden=!value;
    el('visual-toggle').setAttribute('aria-expanded',!!value);
    if(value){mode=value==='strings'&&!staff?'piano':value;paint();}
    resize();
  }
  el('visual-toggle').onclick=()=>show(panel.hidden?mode:null);
  el('v-close').onclick=()=>show(null);
  el('v-strings').onclick=()=>show(preferred='strings');
  el('v-piano').onclick=()=>{if(staff)preferred='piano';show('piano');};
  function select(t){
    track=t;staff=t?.staves.find(s=>s.isStringed&&!s.isPercussion);
    capo=staff?.capo||0;
    el('v-strings').disabled=!staff;
    el('v-setup').disabled=el('setup-current').disabled=!t||t.isPercussion;
    el('setup-current').hidden=!t;
    mode=!staff||t.playbackInfo.program<8?'piano':preferred;
    if(!panel.hidden)paint();
    return capo;
  }
  return {select,sync,reset(){show(null);select(null);indexed=null;bars=[];stage.replaceChildren();cells.clear();active=[];roll=[];editing=null;}};
}
