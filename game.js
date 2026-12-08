(() => { 'use strict'; const modules={"./main.cjs": function(module,exports,require){
const {ZONES,MATERIALS,BRANCHES,CAPS,EFFECTS,stats,price}=require('./data.cjs');
const {fresh,validate,load,store}=require('./save.cjs');
const {createRun,step,aim,steer,cast}=require('./mine.cjs');
const {createRenderer}=require('./render.cjs');
const foremanLines=require('./foreman-lines.cjs');
const {createPlatform,createAdClock,creditGold,rewardGold}=require('./yandex.cjs');
const {initVK,canRewardVK}=require('./vk.cjs');
const {createVkSave}=require('./vk-save.cjs');
const $=id=>document.getElementById(id);
const assetBase=new URL('.',document.currentScript?.src||document.baseURI);
const renderer=createRenderer($('canvas'));
const preview=createRenderer($('preview'));
const held=new Map();
function clearMovement(){held.clear();syncMovement();}
function syncMovement(){
  const direction=[...held.values()].at(-1)||0;
  if(run)steer(run,direction);
  $('moveLeft').toggleAttribute('data-held',direction===-1);
  $('moveRight').toggleAttribute('data-held',direction===1);
}
let {state,available}=load();
let zone=state.frontier, tab=0, screen='entrance', run=null, paused=false, saveClock=0, noticeTimer, audio;
let previewDirty=true, drawnRun=null, shaftShift=null;
const seenPurchases=new Set();
let affordablePurchases=new Set();
const text=(ru,en)=>state.settings.lang?en:ru;
const local=value=>value[state.settings.lang];
const fmt=n=>Math.floor(n).toLocaleString(text('ru-RU','en-US'));
const duration=n=>`${Math.floor(n/3600)}:${String(Math.floor(n/60)%60).padStart(2,'0')}:${String(Math.floor(n)%60).padStart(2,'0')}`;
let sdk, cloud, cloudClock=0, lastCloud, cloudPending=false, externalPaused=false, playing=false;
const adClock=createAdClock();
let platform=createPlatform();
const vkUser=document.documentElement.hasAttribute('data-vk')?new URLSearchParams(location.search).get('vk_user_id'):null;
let vkSave;
if(/^[1-9]\d*$/.test(vkUser??'')&&window.vkBridge?.isEmbedded()){
  state=fresh();zone=state.frontier;
  vkSave=createVkSave(window.vkBridge,vkUser,validate,{getItem:key=>localStorage.getItem(key),setItem:(key,value)=>localStorage.setItem(key,value)});
}
function save(){if(vkSave)vkSave.save(state);else available=store(state);}
async function saveCloud(flush=false){
  if(vkSave){vkSave.save(state);return vkSave.flush();}
  if(!cloud)return;
  if(cloudPending)return;
  const snapshot=JSON.stringify(state);
  if(snapshot===lastCloud)return;
  cloudPending=true;
  try{await cloud.setData({campaign:JSON.parse(snapshot)},flush);lastCloud=snapshot;}catch{}
  finally{cloudPending=false;}
}
function syncGameplay(){
  const active=Boolean(run&&!run.done&&!paused&&!platform.busy&&!externalPaused&&!document.hidden&&!$('dialog').open);
  if(active===playing)return;
  playing=active;
  sdk?.features?.GameplayAPI?.[active?'start':'stop']?.();
}
function syncAudio(){
  if(!audio)return;
  const silent=platform.busy||externalPaused||document.hidden;
  (silent?audio.suspend():audio.resume()).catch(()=>{});
}
function updatePurchase(){
  const item=$('permanentGold');
  item.hidden=!platform.price&&!platform.owned;
  item.disabled=platform.busy||platform.owned;
  item.textContent=platform.owned?text('×3 к золоту активно','×3 gold active'):text(`×3 к золоту всегда · ${platform.price}`,`×3 gold forever · ${platform.price}`);
  if(!platform.owned&&platform.currencyIcon){
    const icon=document.createElement('img');
    icon.src=platform.currencyIcon;icon.alt='';icon.width=16;icon.height=16;
    item.append(' ',icon);
  }
}
function showScheduledAd(){
  if(sdk?.isVK||!adClock.due||run||document.hidden||externalPaused||platform.busy||!platform.fullscreen||$('dialog').open)return;
  adClock.reset();
  void platform.advertise(false);
}
function updateText(id,value){const element=$(id);if(element.textContent!==value)element.textContent=value;}
function purchase(label,action,disabled,key,style='secondary'){
  const item=button(label,action,disabled,style);
  if(!disabled){
    item.classList.add('affordable');
    if(!seenPurchases.has(key))item.classList.add('newly-affordable');
    seenPurchases.add(key);
  }
  return item;
}
function canBuyMaterial(){
  const next=MATERIALS[state.material+1];
  return !!next&&(state.material<6?state.frontier>state.material:state.shell)&&state.money>=next.price;
}
function branchLocked(index){return index===5&&!state.unlocked.some(id=>EFFECTS.some(e=>e[0]===id&&!e[3]));}
function purchaseCounts(){
  const current=new Set();
  if(canBuyMaterial())current.add(`material${state.material+1}`);
  let upgrades=current.size;
  state.levelsByMaterial[state.equipped].forEach((level,index)=>{
    if(!branchLocked(index)&&level<CAPS[state.equipped]&&state.money>=price(index,level,state.equipped)){
      current.add(`upgrade${state.equipped}-${index}`);upgrades++;
    }
  });
  let effects=0;
  for(const [id,unlock,cost] of EFFECTS)if(!state.unlocked.includes(id)&&state.frontier>=unlock&&state.shards>=cost){current.add(id);effects++;}
  for(const key of affordablePurchases)if(!current.has(key))seenPurchases.delete(key);
  affordablePurchases=current;
  return [upgrades,effects,0];
}
function notice(message){$('notice').textContent=message; $('notice').hidden=false; clearTimeout(noticeTimer); noticeTimer=setTimeout(()=>$('notice').hidden=true,3800);}
function tone(frequency,volume=.035){
  if(state.settings.mute||!audio||audio.state!=='running')return;
  const oscillator=audio.createOscillator(), gain=audio.createGain(), now=audio.currentTime;
  oscillator.type='triangle'; oscillator.frequency.setValueAtTime(frequency,now);
  oscillator.frequency.exponentialRampToValueAtTime(frequency*.65,now+.12);
  gain.gain.setValueAtTime(volume,now); gain.gain.exponentialRampToValueAtTime(.001,now+.15);
  oscillator.connect(gain).connect(audio.destination); oscillator.start(); oscillator.stop(now+.16);
}
function button(label,action,disabled=false,style='secondary'){
  const element=document.createElement('button'); element.type='button'; element.className=style;
  element.textContent=label; element.disabled=disabled; element.onclick=action; return element;
}
function node(tag,content,style){const element=document.createElement(tag); element.textContent=content; if(style)element.className=style; return element;}
function sceneArt(kind,index=0){
  const colors=['#ffca67','#75d9ff','#bf82f0','#8be097','#f28b63','#fff0ae','#df8ca8'];
  const glow=colors[index%colors.length];
  const block=(x,y,color='#86654d')=>`<rect x="${x}" y="${y}" width="18" height="18" fill="#171722"/><rect x="${x+2}" y="${y+2}" width="14" height="14" fill="${color}"/><path d="M${x+3} ${y+5}h5v2h-5m6 5h4v2h-4" fill="${glow}" opacity=".72"/>`;
  const glyphs=[
    `<g class="scene-impact"><path d="M22 28L35 16l5 6 12-11" fill="none" stroke="${glow}" stroke-width="3"/><path d="M45 8l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#fff5c5"/></g>`,
    `<g class="scene-shield"><path d="M34 8l14 6v10q-2 11-14 17-12-6-14-17V14z" fill="#54816b" stroke="${glow}" stroke-width="2"/><path d="M34 14v20m-8-10h16" stroke="#eaffd8" stroke-width="3"/></g>`,
    `<g class="scene-speed"><path d="M8 17h16M5 24h19M11 31h14" stroke="${glow}" stroke-width="3"/><path d="M34 9v28M29 14l5-5 5 5m-10 18 5 5 5-5" fill="none" stroke="#fff0ad" stroke-width="3"/></g>`,
    `<g class="scene-splash"><circle cx="34" cy="24" r="6" fill="${glow}"/><path d="M34 7v10m0 14v10M17 24h10m14 0h10M22 12l7 8m10 9 7 8m0-25-7 8m-10 9-7 8" stroke="${glow}" stroke-width="3"/></g>`,
    `<g class="scene-coin"><circle cx="34" cy="24" r="11" fill="#f0b842" stroke="#fff0a1" stroke-width="2"/><path d="M36 16h-5v7h6v8h-7m4-18v22" fill="none" stroke="#fff0a1" stroke-width="2"/></g>`,
    `<g class="scene-drone"><path d="M25 17h18v13H25zM18 12h11v4m10 0h9m-29 18h10m12 0h10" fill="#415761" stroke="${glow}" stroke-width="2"/><circle cx="34" cy="23" r="3" fill="#fff1b0"/><path d="M33 30l-6 10h14l-6-10" fill="${glow}" opacity=".65"/></g>`,
    `<g class="scene-control"><path d="M34 8L20 26h11l-3 15 20-22H36z" fill="${glow}" stroke="#fff3c1" stroke-width="2"/></g>`,
    `<g class="scene-active"><path d="M12 31l17-17 4 4-17 17zm21-14 12 12m-5-16 5 5m-19 4 10 10" fill="none" stroke="${glow}" stroke-width="4"/><path d="M48 9v8m-4-4h8" stroke="#fff1b0" stroke-width="2"/></g>`,
    `<g class="scene-drill"><path d="M21 10h26v10H21zm5 10v18m16-18v18M22 29h24" fill="none" stroke="${glow}" stroke-width="3"/><path d="M34 23v18m-5-6 5 6 5-6" stroke="#fff0b0" stroke-width="3"/></g>`,
    `<g class="scene-chain"><path d="M10 24h13m9 0h13" stroke="${glow}" stroke-width="3"/><rect x="23" y="16" width="9" height="16" fill="#6890a3"/><path d="M24 25l4-6-2 5h4l-5 7 2-6z" fill="#e4ffff"/></g>`,
    `<g class="scene-geode"><path d="M14 17l19-9 18 11-4 17-17 8-18-13z" fill="#4b365b" stroke="${glow}" stroke-width="2"/><path d="M26 34l-3-13 10-8 10 9-3 12-8 5z" fill="${glow}"/><path d="M32 15l1 19m-8-12h17" stroke="#f5e9ff" stroke-width="2"/></g>`,
    `<g class="scene-camp"><path d="M9 35l24-22 25 22z" fill="#76513f" stroke="${glow}" stroke-width="2"/><path d="M28 35V25l6-7 6 7v10" fill="#221b25"/><path d="M33 38q-7-8 0-14 2 5 6 7-1 7-6 7" fill="#f89d45"/><path d="M12 39h42" stroke="#b99a76" stroke-width="3"/></g>`
  ];
  const body=kind==='mine'?glyphs[11+index%2]:glyphs[kind]||glyphs[index%glyphs.length];
  return `<svg viewBox="0 0 68 48" aria-hidden="true" shape-rendering="crispEdges">${block(0,15)}${block(50,15)}<path class="scene-track" d="M9 39h50" stroke="#514451" stroke-width="2"/><g class="scene-pick"><path d="M31 26l14-15 5 4-14 15zm-3-5q8-10 20-8l-5 4q-6-2-12 5z" fill="#bf8152" stroke="#f6d193" stroke-width="1.6"/><circle cx="34" cy="24" r="3" fill="#ffe6a0"/></g>${body}</svg>`;
}
function addScene(item,kind,index=0){
  const animation=node('div','','workshop-scene');
  animation.dataset.scene=kind;
  animation.innerHTML=sceneArt(kind,index);
  animation.setAttribute('aria-hidden','true');
  item.append(animation);
  item.addEventListener('pointerdown',event=>{if(event.target.closest('button'))return;item.classList.add('scene-playing');setTimeout(()=>item.classList.remove('scene-playing'),900);});
  item.addEventListener('focusin',()=>item.classList.add('scene-playing'));
  item.addEventListener('focusout',()=>item.classList.remove('scene-playing'));
  return item;
}
function row(title,description,action,art='impact',index=0){const item=node('div','','shop-row'); const copy=node('div',''); copy.append(node('strong',title),node('div',description,'muted')); item.append(copy,action); return addScene(item,art,index);}
let lastCurrencies;
function currencies(){
  const key=`${state.money}/${state.shards}/${state.settings.lang}`;
  if(key===lastCurrencies)return;
  lastCurrencies=key;
  updateText('money',fmt(state.money));updateText('shards',fmt(state.shards));
}
function renderPanel(){
  const panel=$('panel'); const focused=document.activeElement; const restore=panel.contains(focused)?[...panel.querySelectorAll('button')].indexOf(focused):-1;
  panel.replaceChildren();
  const m=MATERIALS[state.equipped], s=stats(state);
  const heading=node('div','','zone-card');
  heading.append(node('div',text('ТЕКУЩАЯ КИРКА','CURRENT PICKAXE'),'eyebrow'),node('h2',local(m.name)),node('div',`${fmt(s.damage)} ${text('урона','damage')} · ${fmt(s.hp)} ${text('прочности','durability')}${state.prestige?` · ${text('Престиж','Prestige')} ${state.prestige}`:''}`,'muted'));
  panel.append(heading);
  const tabs=node('div','','tabs');
  const counts=purchaseCounts();
  [['⛏','Прокачка','Upgrades'],['✦','Эффекты','Effects'],['▣','Шахты','Zones']].forEach(([icon,ru,en],index)=>{
    const item=button(`${icon} ${text(ru,en)}`,()=>{tab=index;renderPanel();},false,`tab${tab===index?' selected':''}`);
    item.setAttribute('aria-pressed',String(tab===index));
    if(counts[index])item.append(node('span',String(counts[index]),'purchase-count'));
    tabs.append(item);
  });
  panel.append(tabs);
  const list=node('div','','shop-list'); panel.append(list);
  if(tab===0){
    const next=MATERIALS[state.material+1], open=state.material<6?state.frontier>state.material:state.shell;
    if(next){
      const nextIndex=state.material+1;
      list.append(row(local(next.name),open?text('Сильнее предыдущей. Прокачка с нуля.','Stronger than the last. Starts at level zero.'):text('Открой следующий рубеж','Reach the next checkpoint'),purchase(`◈ ${fmt(next.price)}`,()=>{if(!canBuyMaterial())return;state.money-=next.price;state.material=nextIndex;state.equipped=nextIndex;state.levels=state.levelsByMaterial[nextIndex].slice();zone=Math.min(zone,state.frontier);changed('material');},!!run||!canBuyMaterial(),`material${nextIndex}`,'primary'),'material',nextIndex));
    }
    const owned=node('div','','owned-picks');
    owned.append(node('strong',text('Мои кирки','My pickaxes')));
    const pickMenu=node('select','','pick-menu');
    pickMenu.setAttribute('aria-label',text('Мои кирки','My pickaxes'));
    pickMenu.onchange=()=>{state.equipped=Number(pickMenu.value);state.levels=state.levelsByMaterial[state.equipped].slice();changed('material');};
    owned.append(pickMenu);
    MATERIALS.forEach((pick,index)=>{
      if(index>state.material)return;
      const levels=state.levelsByMaterial[index];
      const item=button(`${local(pick.name)} · ${levels.reduce((sum,n)=>sum+n,0)}/160`,()=>{if(run||state.equipped===index)return;state.equipped=index;state.levels=levels.slice();changed('material');},!!run||state.equipped===index,false);
      item.className=`pick-select${state.equipped===index?' selected':''}`;
      owned.append(item);
      const option=node('option',item.textContent);
      option.value=index;option.selected=state.equipped===index;
      pickMenu.append(option);
    });
    list.append(owned);
    const upgrades=node('div','','upgrade-grid');
    list.append(upgrades);
    BRANCHES.forEach(([label,,details],index)=>{
      const level=state.levelsByMaterial[state.equipped][index], cost=price(index,level,state.equipped), max=CAPS[state.equipped];
      const locked=branchLocked(index);
      const boosted = index===0 ? text('+12,2% базового урона','+12.2% base damage') : text('+7,5% базовой прочности','+7.5% base durability');
      const description = index<2&&level<4 ? boosted : local(details);
      const upgrade = row(`${local(label)} · ${level}/${max}`,locked?text('Открой пассивный эффект','Unlock a passive effect'):level<max&&(level+1)%5===0?`${description} · ${text('Бонус за 5 уровней','5-level bonus')}`:description,purchase(level>=max?text('Макс.','Max'):`◈ ${fmt(cost)}`,()=>{state.money-=cost;state.levelsByMaterial[state.equipped][index]++;state.levels=state.levelsByMaterial[state.equipped].slice();changed(`upgrade${index}`);},!!run||locked||level>=max||state.money<cost,`upgrade${state.equipped}-${index}`),index,index);
      upgrade.classList.add('upgrade-row');
      const meter = node('div', '', 'upgrade-meter');
      meter.setAttribute('aria-hidden', 'true');
      const fill = node('span', '');
      fill.style.width = `${100 * level / max}%`;
      meter.append(fill);
      upgrade.firstElementChild.append(meter);
      upgrades.append(upgrade);
    });
  }else if(tab===1){
    for(const [id,unlock,cost,active,label,desc] of EFFECTS){
      const owned=state.unlocked.includes(id), equipped=state.active===id||state.passives.includes(id), limit=state.frontier>=4?2:1;
      const description=`${active?text('Активный','Active'):text('Пассивный','Passive')} · ${local(desc)}`;
      list.append(row(local(label),state.frontier<unlock?`${description} · ${text('Рубеж','Milestone')} ${unlock}`:description,(owned?button:purchase)(owned?(equipped?text('Снять','Unequip'):text('Взять','Equip')):`◆ ${cost}`,()=>{
        if(!owned){state.shards-=cost;state.unlocked.push(id);}
        if(active)state.active=equipped?'':id;
        else if(equipped)state.passives=state.passives.filter(x=>x!==id);
        else if(state.passives.length<limit)state.passives.push(id);
        else if(owned)notice(text('Сними одну пассивку, чтобы освободить слот.','Unequip a passive to free up a slot.'));
        changed('effect');
      },!!run||state.frontier<unlock||(!owned&&state.shards<cost),owned?'secondary':id),active?['redirect','burst','resonance'].includes(id)?id==='burst'?'splash':'active':'active':['shards','lightning','drone','drill'].includes(id)?id:'chain',unlock));
    }
  }else{
    ZONES.forEach((entry,index)=>list.append(row(`${index+1}. ${local(entry.name)}`,index>state.frontier?text('Пробей предыдущий затвор','Break the previous gate'):`${entry.count} ${text('блоков','blocks')}`,button(zone===index?text('Выбрана','Selected'):text('Выбрать','Select'),()=>{zone=index;renderAll();speak(`lore${zone}`);},!!run||zone===index||index>state.frontier),'mine',index)));
  }
  if(state.won&&!run)list.append(button(text('Начать Престиж','Start Prestige'),prestige,false,'primary'));
  if(restore>=0){const next=[...panel.querySelectorAll('button')][restore]; if(next&&!next.disabled)next.focus();}
}
function navigate(target){
  if(run)return;
  screen=target;
  renderAll();
}
function controls(){
  $('mineScreen').hidden=!run;
  if(screen==='descent')document.body.style.setProperty('--shaft-art',`url('${new URL(`shaft-biome-${zone}.svg`,assetBase)}')`);
  if(run)document.body.dataset.shaft=run.zone;
  else document.body.removeAttribute('data-shaft');
  $('entranceScreen').hidden=screen!=='entrance';
  $('workshopScreen').hidden=screen!=='workshop';
  $('descentReadyScreen').hidden=screen!=='descent'||!!run;
  $('launch').hidden=!!run;
  document.body.dataset.screen=screen;
  for(const target of ['entrance','workshop','descent']){
    const item=$(`${target}Nav`);
    item.setAttribute('aria-pressed',String(screen===target));
    item.disabled=!!run;
  }
  $('workshopTitle').textContent=text('Мастерская','Workshop');

  const checkpoint=state.checkpoints[zone];
  const zoneLabel=local(ZONES[zone].name)+(checkpoint?` · ${text('рубеж','checkpoint')} ${checkpoint}`:'');
  updateText('workshopZone',zoneLabel);
  for(const el of document.querySelectorAll('[data-zone-label]'))el.textContent=zoneLabel;
  $('launch').textContent=`↓ ${text('Спуск','Descend')}`;
  $('hint').textContent=text('Удерживай стрелки или A/D. Нажми на блок, чтобы отметить его.','Hold the arrows or A/D. Tap a block to mark it.');
  $('moveLeft').setAttribute('aria-label',text('Двигаться влево','Move left'));
  $('moveRight').setAttribute('aria-label',text('Двигаться вправо','Move right'));
  $('mineTitle').textContent=local(ZONES[zone].name);
  $('pause').textContent=text('Пауза','Pause');
  $('settings').textContent='⚙';
  $('settings').setAttribute('aria-label',text('Настройки','Settings'));
  $('settings').title=text('Настройки','Settings');
  if(run)updateHud();
}
function updateHud(){
  updateText('hp',`${Math.max(0,Math.ceil(run.hp))} / ${run.maxHp}`);
  $('hpBar').max=run.maxHp;
  $('hpBar').value=run.hp;
  $('hpBar').setAttribute('aria-label',text('Прочность кирки','Pickaxe durability'));
  const depth=Math.max(0,Math.floor(run.y));
  updateText('depth',`${text('Глубина','Depth')} ${depth} / ${run.rows} · ×${(1+.01*Math.max(0,depth-(run.startDepth||0))).toFixed(2)} ${text('к монетам','coin value')}`);
  $('moveLeft').disabled=run.done;
  $('moveRight').disabled=run.done;
  updateText('earnings',`+${fmt(run.earned*run.goldMultiplier)}`);
  updateText('combo',`×${run.combo}`);
  const effect=EFFECTS.find(e=>e[0]===run.active);
  $('ability').hidden=!effect;
  if(effect)updateText('ability',run.cooldown>0?`${Math.ceil(run.cooldown)} s`:local(effect[4]));
  $('ability').disabled=run.cooldown>0||paused||run.done;
}
function renderAll(){
  document.body.toggleAttribute('data-reduced-effects',Boolean(state.settings.reduced));
  document.documentElement.lang=text('ru','en'); document.title=text('Путь к ядру','Path to the Core');
  $('title').textContent=document.title;
  if($('subtitle'))$('subtitle').textContent=text('Подземная экспедиция','Underground expedition');
  for(const el of document.querySelectorAll('[data-ru][data-en]'))el.textContent=text(el.dataset.ru,el.dataset.en);
  previewDirty=true;
  currencies();controls();if(screen==='workshop')renderPanel();renderForeman();updatePurchase();
}
let foremanLine;
const heard=new Set();
function speak(...topics){
  const pool=topics.flatMap(key=>foremanLines[key]||[]);
  let choices=pool.filter(line=>!heard.has(line));
  if(!choices.length) choices=pool.filter(line=>line!==foremanLine).sort((a,b)=>[...heard].indexOf(a)-[...heard].indexOf(b)).slice(0,1);
  if(!choices.length)return;
  foremanLine=choices[Math.floor(Math.random()*choices.length)];
  heard.delete(foremanLine);
  heard.add(foremanLine);
  if(heard.size>40)heard.delete(heard.values().next().value);
  renderForeman();
  const card=$('foremanLine').closest('.foreman');
  card.classList.remove('speaking');
  if(!state.settings.reduced){void card.offsetWidth;card.classList.add('speaking');}
}
function renderForeman(){if(foremanLine)$('foremanLine').textContent=local(foremanLine);}
$('foremanTalk').onclick=()=>speak('general',`lore${zone}`,...(state.frontier?[`lore${state.frontier}`,'effect']:['intro']));
function changed(topic){save();tone(620);renderAll();if(typeof topic==='string')speak(topic);}
function modal(title,...body){
  const dialog=$('dialog'); $('dialogBody').replaceChildren(node('h2',title),...body); if(!dialog.open)dialog.showModal();
}
function actions(...buttons){const element=node('div','','dialog-actions');element.append(...buttons);return element;}
function close(){if($('dialog').open)$('dialog').close();}
function prestige(){
  modal(text('Престиж','Prestige'),node('p',text('Ты начнёшь с дерева. Деньги, кирки, эффекты и рубежи сбросятся. Сохранятся настройки и история побед.','Start with wood. Money, pickaxes, effects and milestones reset. Settings and victory history remain.')),node('p',`+${Math.min(50,(state.prestige+1)*10)}% ${text('к доходу','income')}`),actions(button(text('Назад','Back'),close),button(text('Подтвердить сброс','Confirm reset'),()=>{state={...fresh(),settings:state.settings,history:state.history,best:state.best,prestige:state.prestige+1};zone=0;tab=0;close();changed();},false,'primary')));
}
function download(){const url=URL.createObjectURL(new Blob([JSON.stringify(state,null,2)],{type:'application/json'}));const link=document.createElement('a');link.href=url;link.download='put-k-yadru-save.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function settings(){
  if(run){paused=true;clearMovement();}
  const list=node('div','','shop-list');
  list.append(row(text('Язык','Language'),text('Русский / English','English / Русский'),button(text('English','Русский'),()=>{state.settings.lang=1-state.settings.lang;changed();settings();})));
  for(const [key,label] of [['reduced',['Приглушить эффекты','Reduce effects']],['mute',['Выключить звук','Mute sound']]])list.append(row(local(label),'',button(state.settings[key]?text('Вкл.','On'):text('Выкл.','Off'),()=>{state.settings[key]=!state.settings[key];changed();settings();})));
  const input=document.createElement('input');input.type='file';input.accept='.json,application/json';input.onchange=async()=>{
    try{const file=input.files[0];if(!file||file.size>250000)throw Error();const incoming=validate(JSON.parse(await file.text()));
      modal(text('Заменить сохранение?','Replace save?'),node('p',text('Текущая кампания будет заменена выбранным файлом.','The selected file will replace the current campaign.')),actions(button(text('Назад','Back'),settings),button(text('Заменить','Replace'),()=>{run=null;paused=false;state=incoming;zone=state.frontier;close();changed();},false,'primary')));
    }catch{notice(text('Не удалось прочитать сохранение','Could not read this save'));}
  };
  modal(text('Настройки','Settings'),list,node('p',vkSave?text('Прогресс привязан к аккаунту ВКонтакте.','Your progress is linked to your VK account.'):available?text('Сохранение хранится в этом браузере.','Your save is stored in this browser.'):text('Хранилище недоступно. Скачай копию перед выходом.','Storage is unavailable. Export a copy before leaving.'),'muted'),actions(button(text('Экспорт','Export'),download),button(text('Импорт','Import'),()=>input.click()),button(text('Готово','Done'),()=>{close();if(run&&!run.done)paused=false;},false,'primary')));
}
function launch(){
  if(run||platform.busy||externalPaused)return;
  try{audio ||= new (window.AudioContext||window.webkitAudioContext)();audio.resume().catch(()=>{});}catch{}
  run=createRun(state,zone,(Date.now()^Math.imul(state.runs+1,2654435761))>>>0);
  run.startSection=run.section;
  run.goldMultiplier=platform.owned?3:1;
  screen='descent';shaftShift=null;
  state.runs++;paused=false;accum=0;clearMovement();save();renderAll();$('canvas').focus();tone(230);
}
async function returnWorkshop(){
  const ended=run;
  if(sdk?.isVK&&ended?.done&&adClock.due&&platform.fullscreen&&!platform.busy){
    adClock.reset();
    modal(text('Загрузка мастерской…','Loading workshop…'));
    await platform.advertise(false);
  }
  const shouldAdvance = ended?.zone === state.frontier - 1 && ended.openedNext;
  run=null;paused=false;screen='workshop';drawnRun=null;
  if(shouldAdvance)zone=state.frontier;
  close();save();renderAll();
  if(ended)void saveCloud(true);
  if(ended)speak(ended.win?'victory':shouldAdvance?`lore${zone}`:ended.section>(ended.startSection??0)?'checkpoint':ended.earned<price(0,state.levelsByMaterial[state.equipped][0],state.equipped)?'weak':'haul');
}
function pause(){
  if(!run||run.done)return;
  paused=true;clearMovement();save();
  modal(text('Пауза','Paused'),actions(button(text('Завершить спуск','End descent'),()=>{run.done=true;run.exited=true;settleRun();}),button(text('Продолжить','Resume'),()=>{paused=false;close();},false,'primary')));
}
function results(){
  const ended=run, victory=run.win;
  const haul=node('p','');
  function updateHaul(){haul.textContent=`◈ +${fmt(ended.earned*(ended.rewarded?3:(ended.goldMultiplier??1)))} · ${duration(ended.time)} · ${text('Лучшее комбо','Best combo')} ${ended.best}`;}
  updateHaul();
  const rewardStatus=node('p','','muted');
  rewardStatus.setAttribute('role','status');
  rewardStatus.hidden=true;
  const back=button(text('В мастерскую','Return to workshop'),returnWorkshop,false,'primary');
  const eligible=run.earned>0&&run.goldMultiplier!==3&&!platform.owned&&(!sdk?.isVK||canRewardVK(run));
  const triple=eligible&&(platform.rewarded||sdk?.isVK)?button(text('Смотреть рекламу: ×3 к золоту','Watch an ad: ×3 gold'),async()=>{
    if(platform.busy||ended.rewarded||run!==ended)return;
    triple.disabled=true;back.disabled=true;rewardStatus.hidden=true;
    await platform.advertise(true,()=>{
      if(run!==ended||!rewardGold(state,ended))return;
      save();void saveCloud(true);currencies();updateHaul();
    },()=>adClock.reset());
    back.disabled=false;
    triple.disabled=ended.rewarded;
    rewardStatus.hidden=false;
    rewardStatus.textContent=ended.rewarded?text('Бонус начислен','Bonus applied'):text('Бонус не начислен. Можно попробовать снова.','No bonus granted. You can try again.');
  },false,'secondary affordable'):null;
  if(triple&&sdk?.isVK){
    triple.hidden=true;
    void sdk.checkReward().then(()=>{triple.hidden=!platform.rewarded;});
  }
  const next=run.sections[run.section+1];
  const target=next ?? (run.rows-1);
  const remaining=Math.max(0,target-run.deepest);
  const depth=node('p',`${text('Глубина за спуск','Deepest row this descent')}: ${run.deepest}. ${victory||run.cleared?'':remaining ? (next==null?text(`До дна: ${remaining} ряд.`,`To the bottom: ${remaining} rows`):text(`До следующего рубежа: ${remaining} ряд.`,`To the next checkpoint: ${remaining} rows`)) : text('Достигнуто дно. Заверши испытание зоны.','Bottom reached. Complete the zone objective.')}`,'muted');
  modal(victory?text('Ядро пробуждено','The Core awakens'):run.cleared?text('Зона пройдена','Zone cleared'):text('Итоги спуска','Descent results'),node('p',victory?text('Мастер: подъёмник снова работает. Мы дошли до ядра.','Foreman: the lift is running again. We reached the Core.'):run.exited?text('Ты завершил спуск досрочно. Добыча сохранена.','You ended the descent early. Your haul was saved.'):text('Добыча доставлена в мастерскую.','Your haul is in the workshop.')),haul,depth,...(victory?[node('p',`${duration(state.seconds)} · ${fmt(state.runs)} ${text('спусков','descents')} · ${fmt(state.broken)} ${text('блоков','blocks')}`)]:[]),rewardStatus,actions(...(triple?[triple]:[]),back));
}
function process(events){
  renderer.effects(events,state.settings);
  let milestone=false;
  for(const event of events){
    if(event.kind==='break'){state.broken++;tone(event.value?310:180,.02);}
    if(event.kind==='gate'&&zone===state.frontier&&zone<6){run.openedNext=true;state.frontier++;state.shards+=state.frontier===6?3:2;milestone=true;notice(text('Затвор пробит. Открыта новая зона.','Gate broken. New zone unlocked.'));}
    if(event.kind==='shard'){
      if(event.blockType==='gem'||++state.rare%3===0){state.shards++;milestone=true;}
    }
    if(event.kind==='checkpoint'&&event.value>state.checkpoints[zone]){
      state.checkpoints[zone]=event.value;
      milestone=true;
      notice(text(`Рубеж сохранён · глубина ${event.value}`,`Checkpoint saved · depth ${event.value}`));
    }
    if(event.kind==='repair'&&event.value>0){
      const restored=event.value.toLocaleString(text('ru-RU','en-US'),{maximumFractionDigits:1});
      notice(text(`Восстановлено ${restored} прочности`,`Restored ${restored} durability`));
      tone(560);
    }
    if(event.kind==='shell'&&!state.shell){state.shell=true;milestone=true;notice(text('Открыта покупка ядритовой кирки','Corestone pickaxe unlocked'));}
    if(event.kind==='win'&&!state.won){state.won=true;state.history=[...state.history,state.seconds].slice(-100);milestone=true;}
  }
  if(milestone){save();currencies();tone(740,.065);}
}
$('launch').onclick=launch;$('settings').onclick=settings;$('pause').onclick=pause;
for(const target of ['entrance','workshop','descent'])$(`${target}Nav`).onclick=()=>navigate(target);
$('permanentGold').onclick=async()=>{
  if(!cloud&&!sdk?.isVK){
    try{await sdk.auth.openAuthDialog();location.reload();}
    catch{notice(text('Войди в аккаунт Яндекса, чтобы купить бонус.','Sign in to your Yandex account to buy the bonus.'));}
    return;
  }
  if(platform.busy||platform.owned||!platform.price)return;
  const bought=await platform.buy();
  if(bought)void saveCloud(true);
  notice(bought?text('×3 к золоту активно со следующего спуска','×3 gold is active from the next descent'):text('Покупка не завершена','Purchase not completed'));
};
window.addEventListener('resize',()=>{previewDirty=true;drawnRun=null;});
function settleRun(){
  creditGold(state,run);
  state.best=Math.max(state.best,run.best);
  if(run.events.length)process(run.events.splice(0));
  if(run.done){accum=0;clearMovement();save();controls();currencies();results();}
}
function activateAbility(){
  if(!run||paused||run.done||$('dialog').open||!cast(run))return;
  settleRun();
  save();controls();currencies();
}
$('ability').onclick=activateAbility;
$('canvas').addEventListener('pointerdown',event=>{
  if(!run||paused||run.done)return;
  const hit=renderer.pick(event,run);
  if(hit.id!=null)aim(run,hit.id);
});
for(const [id,direction] of [['moveLeft',-1],['moveRight',1]]){
  const control=$(id);
  control.addEventListener('pointerdown',event=>{
    if(!run||paused||run.done||event.button!==0)return;
    event.preventDefault();
    control.setPointerCapture(event.pointerId);
    held.set(event.pointerId,direction);
    syncMovement();
  });
  for(const type of ['pointerup','pointercancel','lostpointercapture']){
    control.addEventListener(type,event=>{held.delete(event.pointerId);syncMovement();});
  }
}
const directionKeys={KeyA:-1,ArrowLeft:-1,KeyD:1,ArrowRight:1};
$('dialog').addEventListener('cancel',event=>{event.preventDefault(); if(run?.done)return;close();paused=false;});
document.addEventListener('keydown',event=>{
  if(!run||paused||run.done||$('dialog').open||event.altKey||event.ctrlKey||event.metaKey)return;
  if(directionKeys[event.code]){
    event.preventDefault();
    if(!event.repeat){held.set(event.code,directionKeys[event.code]);syncMovement();}
    return;
  }
  if(event.repeat)return;
  if(event.code==='KeyE')activateAbility();
  if(event.code==='Escape')pause();
  if(event.code==='KeyQ'){
    const options=run.blocks.filter(b=>!b.dead&&Math.abs(b.y-run.y)<3).sort((a,b)=>a.x-b.x||a.y-b.y);
    if(options.length)aim(run,options[(options.findIndex(b=>b.id===run.target)+1)%options.length].id);
  }
});
document.addEventListener('keyup',event=>{if(held.delete(event.code))syncMovement();});
window.addEventListener('blur',clearMovement);
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){clearMovement();if(run&&!paused&&!run.done)pause();save();void saveCloud(true);}
  syncAudio();syncGameplay();
});
window.addEventListener('pagehide',()=>{save();void saveCloud(true);});
let previous=performance.now(),accum=0,hudClock=0;
function frame(now){
  const dt=Math.min(.1,Math.max(0,(now-previous)/1000));previous=now;
  if(!document.hidden&&!platform.busy&&!externalPaused){
    if(!paused&&!$('dialog').open)adClock.advance(dt);
    showScheduledAd();
  }
  syncGameplay();
  if(!document.hidden&&!platform.busy&&!externalPaused&&!paused&&!$('dialog').open){
    if(!state.won)state.seconds+=dt;
    saveClock+=dt;
    if(run&&!run.done){
      accum+=dt;
      while(accum>=1/120&&!run.done){step(run,1/120);accum-=1/120;}
      settleRun();
      hudClock+=dt;if(hudClock>.05){hudClock=0;updateHud();currencies();}
    }
    if(saveClock>=1){saveClock=0;save();}
    cloudClock+=dt;
    if(cloudClock>=15){cloudClock=0;void saveCloud();}
  }
  if(!document.hidden){
    if(run&&(!paused&&!run.done||drawnRun!==run)){
      const shift=Math.round(64*Math.max(0,Math.min(1,run.y/run.rows)));
      if(shift!==shaftShift){shaftShift=shift;document.body.style.setProperty('--shaft-shift',`${-shift}px`);}
      renderer.draw(run,zone,run.material,state.settings);
      drawnRun=run;
    }else if(!run&&screen==='descent'&&previewDirty){
      preview.draw(null,zone,state.equipped,state.settings);
      previewDirty=false;
    }
  }
  requestAnimationFrame(frame);
}
async function start(){
  document.querySelector('.shell').inert=true;
  try{
    const vk=document.documentElement.hasAttribute('data-vk');
    sdk=vk?(window.vkBridge?.isEmbedded()?await initVK(window.vkBridge):undefined):await window.YaGames?.init();
    if(!available||state.runs===0&&state.seconds===0){
      if(sdk?.environment?.i18n?.lang)state.settings.lang=Number(sdk.environment.i18n.lang!=='ru');
    }
    if(sdk){
      platform=createPlatform(sdk,updatePurchase,blocked=>{
        document.body.inert=blocked;
        $('dialog').inert=blocked;
        clearMovement();syncAudio();syncGameplay();
      });
      sdk.on?.('game_api_pause',()=>{externalPaused=true;clearMovement();syncAudio();syncGameplay();});
      sdk.on?.('game_api_resume',()=>{externalPaused=false;syncAudio();syncGameplay();});
      const setupCloud=async()=>{
        if(sdk.isVK){
          sdk.enableInterstitial();
          const campaign=await vkSave?.restore();
          if(campaign){state=campaign;zone=state.frontier;}
          return;
        }
        const player=await sdk.getPlayer();
        if(!player.isAuthorized())return;
        const {campaign}=await player.getData(['campaign']);
        if(campaign){state=validate(campaign);zone=state.frontier;save();}
        cloud=player;
      };
      await Promise.allSettled([setupCloud(),platform.restore()]);
    }
  }catch{}
  renderAll();speak(state.won?'victory':state.runs?`lore${zone}`:'intro');
  document.querySelector('.shell').inert=false;
  sdk?.features?.LoadingAPI?.ready?.();
  previous=performance.now();requestAnimationFrame(frame);
}
void start();

},
"./data.cjs": function(module,exports,require){
const names = [
  ['Почва','Topsoil',13,'#11170f','#514731','#d4ac68'], ['Известняк','Limestone',17,'#151818','#5b6660','#b7ddb8'],
  ['Железные пласты','Iron Seams',21,'#1d1212','#64423b','#ee936e'], ['Золотые жилы','Gold Veins',25,'#20180e','#765634','#ffd15c'],
  ['Алмазные пещеры','Diamond Caverns',29,'#101b25','#355367','#74e3ff'], ['Кристаллический разлом','Crystal Rift',33,'#191229','#593b75','#dd96ff'],
  ['Ядро','The Core',37,'#270d12','#70333b','#ff7559']
];
const ZONES = names.map(([ru,en,rows,...colors]) => ({name:[ru,en],rows:rows*15,count:rows*135,colors}));
const CAMPAIGN_PRICE_MULTIPLIER = 4.5;
const materialSpecs = [
  ['Дерево','Wood',9,128,0,'#c58a54'], ['Камень','Stone',0,0,1200,'#a0aaa9'], ['Железо','Iron',0,0,4800,'#e3d4ca'],
  ['Золото','Gold',0,0,16000,'#ffcf55'], ['Алмаз','Diamond',0,0,55000,'#72e9f4'], ['Резонит','Resonite',0,0,180000,'#a3f2a0'],
  ['Призматический сплав','Prismatic Alloy',0,0,580000,'#d49aff'], ['Ядрит','Corestone',0,0,940000,'#ff8162']
];
const MATERIALS=[];
for(const [index,[ru,en,baseDamage,baseHp,price,color]] of materialSpecs.entries()){
  const previous=MATERIALS[index-1];
  const damage=previous?Math.ceil(previous.damage*(1+.042*20+.08*4+.075*4)*1.3):baseDamage;
  const hp=previous?Math.ceil(previous.hp*(1+.025*20+.05*4+.06*4)*1.3):baseHp;
  MATERIALS.push({name:[ru,en],damage,hp,price:Math.ceil(price*5*CAMPAIGN_PRICE_MULTIPLIER),color});
}
const BRANCHES = [
  [['Урон','Damage'],10,['+4,2% базового урона','+4.2% base damage']],
  [['Прочность','Durability'],22,['+2,5% базовой прочности','+2.5% base durability']],
  [['Рикошет','Ricochet'],25,['Скорость и высота отскока','Speed and bounce height']],
  [['Область удара','Splash'],30,['+0,9 п. п. урона соседям','+0.9 percentage points of splash damage']],
  [['Доход','Income'],35,['+2,2% базовой выплаты','+2.2% base payout']],
  [['Автоэффекты','Auto effects'],40,['+3,2% силы пассивок','+3.2% passive strength']],
  [['Контроль','Control'],24,['+0,45° к коррекции рикошета','+0.45° ricochet steering']]
];
BRANCHES.push([['Боковая скорость','Lateral speed'],27,['Быстрее влево и вправо','Move left and right faster']]);
const CAPS = Array(MATERIALS.length).fill(20);
const EFFECTS = [
 ['turn',1,2,1,['Резкий разворот','Sharp Turn'],['Направляет кирку к метке или вниз','Steers toward the marked block or down']],
 ['burst',3,3,1,['Ударная волна','Shockwave'],['Бьёт по окружающим блокам','Hits nearby blocks']],
 ['resonance',5,4,1,['Резонанс','Resonance'],['Следующий удар запускает два цепных эффекта','Your next hit triggers two chain effects']],
 ['shards',2,1,0,['Осколочный выброс','Shrapnel'],['Разрушения заряжают удар по ближайшему блоку','Breaks charge a hit against a nearby block']],
 ['lightning',4,2,0,['Цепная молния','Chain Lightning'],['Каждый пятый удар поражает до трёх блоков','Every fifth impact strikes up to three blocks']],
 ['drone',5,3,0,['Дрон','Drone'],['Периодически бьёт по отмеченной цели или руде','Periodically hits the marked block or ore']],
 ['drill',6,3,0,['Бур','Drill'],['Каждый восьмой удар пробивает блок снизу','Every eighth impact hits the block beneath']]
];
function stats(state) {
  const levels=state.levelsByMaterial?.[state.equipped??state.material]||state.levels||Array(8).fill(0);
  const [d,h,s,a,i,p,c] = levels;
  const m = MATERIALS[state.equipped??state.material];
  const milestone = level => Math.floor(level / 5);
  const lateral = levels[7] || 0;
  return {damage:m.damage*(1+.042*d+.08*Math.min(d,4)+.075*milestone(d)), hp:Math.ceil(m.hp*(1+.025*h+.05*Math.min(h,4)+.06*milestone(h))), speed:1+.012*s+.016*milestone(s), bounce:Math.min(.76,.48+.005*s+.008*milestone(s)), area:.009*a+.018*milestone(a), income:(1+.022*i+.04*milestone(i))*(1+Math.min(.5,.1*state.prestige)), auto:1+.032*p+.06*milestone(p), control:c*.45+milestone(c), lateral:2.7+.09*lateral+.20*milestone(lateral)};
}
const price = (branch,level,material=0) => {
  const base = Math.ceil(BRANCHES[branch][1]*1.29**level);
  if(level===0&&branch<2)return base;
  const stage=1.85**material;
  return Math.ceil(base*CAMPAIGN_PRICE_MULTIPLIER*stage);
};
module.exports = {ZONES,MATERIALS,BRANCHES,CAPS,EFFECTS,stats,price};

},
"./save.cjs": function(module,exports,require){
const {CAPS,EFFECTS,ZONES,MATERIALS} = require('./data.cjs');
const KEY = 'to-the-core-v1';
function fresh() {
  return {version:3, money:0, shards:0, frontier:0, material:0, equipped:0, levelsByMaterial:MATERIALS.map(()=>Array(8).fill(0)), checkpoints:Array(7).fill(0), unlocked:[], active:'', passives:[], prestige:0, rare:0, shell:false, won:false, runs:0, broken:0, best:0, seconds:0, history:[], settings:{lang:0, reduced:false, mute:false}};
}
function validate(value) {
  const base = fresh();
  if (!value || ![1,2,3].includes(value.version)) throw Error('version');
  for (const key of ['money','shards','frontier','material','prestige','rare','runs','broken','best']) {
    if (!Number.isSafeInteger(value[key]) || value[key]<0) throw Error(key);
    base[key]=value[key];
  }
  if(base.frontier>6||base.material>7||value.equipped!=null&&(!Number.isInteger(value.equipped)||value.equipped<0||value.equipped>=MATERIALS.length))throw Error('progress');
  base.equipped=Number.isInteger(value.equipped)?value.equipped:base.material;
  base.material=Math.max(base.material,base.equipped);
  if(value.version<3){
    if(!Array.isArray(value.levels)||![7,8].includes(value.levels.length)||value.levels.some(level=>!Number.isInteger(level)||level<0||level>CAPS[base.material]))throw Error('levels');
    const legacyLevels=value.levels.slice(0,8).map(level=>Math.min(20,level));
    while(legacyLevels.length<8)legacyLevels.push(0);
    base.levelsByMaterial[base.material]=legacyLevels;
  }else{
    if(!Array.isArray(value.levelsByMaterial)||value.levelsByMaterial.length!==MATERIALS.length)throw Error('levelsByMaterial');
    base.levelsByMaterial=value.levelsByMaterial.map(levels=>{
      if(!Array.isArray(levels)||levels.length!==8||levels.some(level=>!Number.isInteger(level)||level<0||level>20))throw Error('levels');
      return levels.slice();
    });
  }
  if(value.version<3)base.levels=base.levelsByMaterial[base.equipped].slice();
  else delete base.levels;
  base.checkpoints=ZONES.map(({rows},zone)=>{
    const row=(value.checkpoints?.[zone] ?? 0)*(value.version===1?3:1);
    return Number.isInteger(row)&&row>=0&&row<rows&&row%(rows/5)===0?row:0;
  });
  base.seconds=Number.isFinite(value.seconds)&&value.seconds>=0?value.seconds:0;
  base.shell=value.shell===true;
  base.won=value.won===true;
  base.history=Array.isArray(value.history)?value.history.filter(n=>Number.isFinite(n)&&n>=0).slice(-100):[];
  base.unlocked=EFFECTS.filter(e=>Array.isArray(value.unlocked)&&value.unlocked.includes(e[0])&&e[1]<=base.frontier).map(e=>e[0]);
  base.active=EFFECTS.some(e=>e[0]===value.active&&e[3]&&base.unlocked.includes(e[0]))?value.active:'';
  base.passives=EFFECTS.filter(e=>!e[3]&&base.unlocked.includes(e[0])&&Array.isArray(value.passives)&&value.passives.includes(e[0])).map(e=>e[0]).slice(0,base.frontier>=4?2:1);
  for (const key of ['reduced','mute']) base.settings[key]=value.settings?.[key]===true;
  base.settings.lang=value.settings?.lang===1?1:0;
  return base;
}
function load() {
  try { const text=localStorage.getItem(KEY); return {state:text?validate(JSON.parse(text)):fresh(),available:true}; }
  catch { return {state:fresh(),available:false}; }
}
function store(state) {
  try { localStorage.setItem(KEY,JSON.stringify(state)); return true; }
  catch { return false; }
}
module.exports={fresh,validate,load,store};

},
"./mine.cjs": function(module,exports,require){
'use strict';

const { ZONES, MATERIALS, stats } = require('./data.cjs');
const TYPES = {
  soft: [8, 1, 4],
  rare: [12, 1, 40], gate: [100, 3, 70], shell: [150, 3, 90], node: [70, 2, 30], core: [120, 3, 150],
  checkpoint: [8, 1, 10], repair: [8, 1, 4], gem: [11.5, 1.85, 32], cache: [8.5, 1.1, 55],
  // Geology profiles: HP weight, wear, reward, art family, optional family effect strength.
  coal: [9, 1.15, 11, 'coal'], copper: [11, 2.2, 19, 'copper'], clay: [8, 1.05, 5, 'clay'],
  brittle: [9.5, 1.25, 9, 'brittle', .22], mudstone: [8.3, 1.1, 6, 'slate'],
  chalk: [9.6, 1.2, 7, 'slate'], flint: [10.2, 1.5, 8, 'slate'], lignite: [8.8, 1.18, 10, 'ore'],
  pyrite: [9.2, 1.22, 12, 'coal'], malachite: [10.8, 2.12, 18, 'copper'], slate: [10, 1.4, 7, 'slate'],
  shale: [9.6, 1.3, 10, 'brittle', .18], elastic: [10.5, 1.65, 12, 'elastic', .28],
  phyllite: [10.3, 1.48, 9, 'slate'], granite: [14, 3.8, 17, 'granite'], hornfels: [10.1, 3, 14, 'chain'],
  bornite: [11.2, 2.15, 20, 'copper'], hematite: [10.7, 2, 11, 'ore'], schist: [10.1, 1.42, 8, 'slate'],
  dolomite: [9.7, 1.31, 10, 'brittle', .24], serpentine: [10.6, 1.72, 13, 'elastic', .22],
  abrasive: [12, 4.4, 22, 'abrasive'], gneiss: [13.8, 3.65, 18, 'granite'], lodestone: [10.8, 3, 15, 'chain'],
  goldVein: [10.4, 1.96, 10, 'ore'], electrum: [10.9, 2.08, 12, 'ore'], marl: [8.1, 1.08, 6, 'clay'],
  gypsum: [9.4, 1.28, 9, 'brittle', .27], tuff: [10.4, 1.61, 13, 'elastic', .18],
  pumice: [11.7, 4.25, 21, 'abrasive'], granodiorite: [13.9, 3.7, 18, 'granite'], breccia: [10.9, 3.05, 16, 'chain'],
  sapphireOre: [9.8, 2.04, 11, 'ore'], diamondOre: [10.1, 2.15, 13, 'ore'], argillite: [10.2, 1.45, 8, 'slate'],
  obsidian: [9.6, 1.32, 11, 'brittle', .3], basalt: [11.9, 3.08, 15, 'hard'],
  emery: [12.4, 4.48, 24, 'abrasive'], diorite: [14.2, 3.85, 19, 'granite'], fulgurite: [12.2, 3.14, 17, 'chain'],
  ilmenite: [9.7, 1.98, 12, 'ore'], rutile: [10, 2.12, 14, 'ore'], pitchstone: [9.5, 1.26, 10, 'brittle', .23],
  perlite: [9.8, 1.29, 11, 'brittle', .32], scoria: [10.7, 1.7, 14, 'elastic', .31],
  eclogite: [11.8, 3.07, 16, 'hard'], chain: [12, 3, 14, 'chain'], pegmatite: [12.3, 3.12, 18, 'chain'],
  wolframite: [9.9, 2.03, 13, 'ore'], cassiterite: [10.2, 2.17, 15, 'ore'], phosrock: [10.1, 1.47, 9, 'slate'],
  peridotite: [11.9, 3.05, 16, 'hard'], kimberlite: [10.8, 1.72, 15, 'elastic', .34],
  corundum: [12.5, 4.52, 25, 'abrasive'], gabbro: [14.3, 3.88, 20, 'granite'], resonite: [12.4, 3.18, 19, 'chain']
};
const GEOLOGY = [
  ['coal', 'copper', 'clay', 'brittle', 'mudstone', 'chalk', 'flint', 'lignite'],
  ['pyrite', 'malachite', 'slate', 'shale', 'elastic', 'phyllite', 'granite', 'hornfels'],
  ['bornite', 'hematite', 'schist', 'dolomite', 'serpentine', 'abrasive', 'gneiss', 'lodestone'],
  ['goldVein', 'electrum', 'marl', 'gypsum', 'tuff', 'pumice', 'granodiorite', 'breccia'],
  ['sapphireOre', 'diamondOre', 'argillite', 'obsidian', 'basalt', 'emery', 'diorite', 'fulgurite'],
  ['ilmenite', 'rutile', 'pitchstone', 'perlite', 'scoria', 'eclogite', 'chain', 'pegmatite'],
  ['wolframite', 'cassiterite', 'phosrock', 'peridotite', 'kimberlite', 'corundum', 'gabbro', 'resonite']
];
const H = 1 / 120, R = .22, G = 10, W = 9, RUN_LIMIT = 300;
const HIT_TIERS = [2.2, 3.15, 5.4];
const ZONE_HP = [1,1.1,1.22,1.35,1.5,1.67,1.85];
const artFor = type => TYPES[type][3] || ({ gem: 'ore', cache: 'soft', rare: 'ore' })[type] || 'soft';
const isRelay = b => b.art === 'chain';
const isDeposit = b => ['ore', 'coal', 'copper'].includes(b.art);
const blockHp = (zone, type) => {
  const tier = zone === 0 ? 0 : zone < 4 ? 1 : 2;
  const hits = HIT_TIERS[tier];
  const base = MATERIALS[zone].damage;
  const [weight] = TYPES[type];
  if (type === 'rare') return Math.round(base * hits);
  if (['gate', 'shell', 'node', 'core'].includes(type)) return Math.round(base * (tier + 1) * weight / 18);
  return Math.round(base * hits * weight / 8 * ZONE_HP[zone]);
};
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const special = b => ['gate', 'shell', 'node', 'core', 'checkpoint', 'repair'].includes(b.type);
const emit = (r, kind, b, value, detail) => r.events.push({
  kind, x: b.x, y: b.y, zone: r.zone, blockType: b.type, art: b.art,
  ...(value === undefined ? {} : { value }), ...detail
});

function createRun(state, zone, seed = 0) {
  zone = clamp(Math.trunc(zone) || 0, 0, ZONES.length - 1);
  let s = 2166136261;
  for (const c of String(seed)) s = Math.imul(s ^ c.charCodeAt(0), 16777619);
  const random = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const { rows } = ZONES[zone], blocks = [], grid = [];
  const sections = Array.from({ length: 5 }, (_, i) => Math.floor(i * rows / 5));
  const saved = state.checkpoints?.[zone];
  const start = sections.includes(saved) ? saved : 0;
  let eligibleCount = 0;
  function put(col, row, type) {
    const id = row * W + col, dead = row < start;
    const max = row === start && col === 4 ? Math.min(blockHp(zone, type), MATERIALS[0].damage * 2) : blockHp(zone, type);
    const b = { id, x: col + .5, y: row + .5, hp: dead ? 0 : max, max, type, art: artFor(type), dead };
    if (!dead) eligibleCount++;
    blocks.push(b);
    grid[id] = b;
  }
  const final = zone === ZONES.length - 1;
  const centerObjectives = final ? new Map([
    [rows - 8, 'shell'], [rows - 6, 'node'], [rows - 4, 'node'],
    [rows - 3, 'node'], [rows - 1, 'core']
  ]) : new Map([[rows - 1, 'gate']]);
  const repairs = new Map();
  sections.forEach((start, section) => {
    const end = sections[section + 1] ?? rows;
    for (let i = 0; i < 4; i++) {
      const row = start + Math.floor((end - start) * (i + 1) / 5);
      repairs.set(row, (section + i) % 2 ? 5 : 3);
    }
  });
  const geology = GEOLOGY[zone];
  for (let row = 0; row < rows; row++) {
    const vein = 2 + Math.round(Math.sin(row * .62));
    for (let col = 0; col < W; col++) {
      const roll = random();
      const oreChance = col === vein || col === W - 1 - vein ? .72 : .32;
      let type = 'soft';
      if (col === 4) {
        type = centerObjectives.get(row) || (row && sections.includes(row) ? 'checkpoint' : row === 0 || (zone === 0 && row === 2) ? geology[1] : 'soft');
        if (type === 'soft') type = row % 10 === 5 ? geology[6] : row % 5 === 1 ? geology[3] : geology[2];
      } else if (col === repairs.get(row)) {
        type = 'repair';
      } else if (row > 0) {
        type = roll < oreChance * .55 ? geology[0] : roll < oreChance ? geology[1] :
          roll < .75 ? geology[2] : roll < .8 ? geology[3] : roll < .84 ? geology[4] :
          roll < .87 ? geology[5] : roll < .89 ? 'gem' : roll < .90 ? 'cache' :
          roll < .94 ? geology[6] : geology[7];
      }
      put(col, row, type);
    }
  }
  const p = stats(state), material = Number(state.equipped ?? state.material) || 0;
  const maxHp = p.hp || MATERIALS[material]?.hp || MATERIALS[0].hp;
  return {
    zone, blocks, x: 4.5, y: start - 1.2, startDepth:start, angle: 0, hp: maxHp, maxHp, time: 0, earned: 0,
    sections, section: sections.indexOf(start), deepest: start, remaining: eligibleCount,
    combo: 0, best: 0, events: [], target: null, steer: 0, cooldown: 0, done: false, win: false,
    rows, grid, p, material, active: state.active, passives: new Set(state.passives || []),
    vx: 0, vy: 0, carry: 0, lastBreak: -Infinity, lastHit: 0, hits: 0, directBreaks: 0,
    recovery: 0, targetUntil: 0, brakeUntil: 0, resonanceUntil: 0, droneAt: 6,
    rareAt: zone === 0 ? 12 : 35 + random() * 30, rareRoll: random(), rare: null,
    shellOpen: !final, nodes: 0, stoneUsed: false, coreUsed: false, released: null
  };
}

const eligible = (r, b) => b && !b.dead && (b.type !== 'node' || r.shellOpen) && (b.type !== 'core' || r.nodes === 3);
const mark = r => r.target === null ? null : r.grid[r.target];
function near(r, source, radius, filter = () => true) {
  const first = Math.max(0, Math.ceil(source.y - radius - .5));
  const last = Math.min(r.rows - 1, Math.floor(source.y + radius - .5));
  const result = [];
  for (let id = first * W; id < (last + 1) * W; id++) {
    const b = r.grid[id];
    if (b !== source && eligible(r, b) && dist(source, b) <= radius && filter(b)) result.push(b);
  }
  return result.sort((a, b) => dist(source, a) - dist(source, b) || a.id - b.id);
}
function checkpoint(r, depth) {
  while (r.section + 1 < r.sections.length && depth >= r.sections[r.section + 1]) {
    const row = r.sections[++r.section];
    emit(r, 'checkpoint', r.grid[row * W + 4], row);
  }
}

const adjacent = (r, b) => [b.id - W, b.id + W, ...(b.id % W ? [b.id - 1] : []), ...(b.id % W < W - 1 ? [b.id + 1] : [])].map(i => r.grid[i]);

function damage(r, entries) {
  const queue = entries.slice(), relays = new Set();
  const relay = (b, power, dead, forced) => {
    if (relays.has(b.id) || !isRelay(b)) return;
    let targets, amount;
    if (r.zone === 1 || r.zone === 3) {
      if (!dead && !forced) return;
      targets = r.zone === 1 ? adjacent(r, b) : near(r, b, 1.5);
      amount = b.max * (r.zone === 1 ? .5 : .7);
    } else {
      targets = near(r, b, 3, t => isRelay(t) || (r.zone === 6 && t.type === 'node')).slice(0, r.zone >= 5 ? 2 : 1);
      amount = power * (r.zone === 2 ? .4 : .5);
    }
    relays.add(b.id);
    emit(r, 'effect', b);
    for (const target of targets) if (eligible(r, target) && queue.length < entries.length + 32) {
      queue.push([target, amount * (r.material === 5 ? 1.2 : 1)]);
      emit(r, 'chain', b, undefined, { toX: target.x, toY: target.y });
    }
  };
  for (let i = 0; i < queue.length; i++) {
    const [b, power, direct, forced] = queue[i];
    if (!eligible(r, b) || !Number.isFinite(power) || power <= 0) continue;
    if (forced) { relay(b, power, false, true); continue; }
    const dealt = Math.max(1, Math.round(power));
    b.hp = Math.max(b.type === 'core' && !direct ? 1 : 0, b.hp - dealt);
    emit(r, direct ? 'hit' : 'effect', b, dealt);
    if (!b.hp) {
      b.dead = true;
      r.remaining--;
      if (b.type === 'checkpoint' && r.y >= b.y - 2) checkpoint(r, Math.floor(b.y));
      if (b.type === 'repair') {
        const amount = Math.min(r.maxHp - r.hp, r.maxHp * .25);
        r.hp += amount;
        emit(r, 'repair', b, amount);
      }
      if (r.target === b.id) r.target = null;
      r.combo = r.time - r.lastBreak <= 2.5 ? r.combo + 1 : 1;
      r.lastBreak = r.time;
      r.best = Math.max(r.best, r.combo);
      const depthBonus=1+.01*Math.max(0,Math.floor(b.y)-r.startDepth);
       const value = Math.floor(.5 * TYPES[b.type][2] * 2.8 ** r.zone * depthBonus * (r.p.income || 1) * (1 + (r.material === 3 ? .06 : .05) * Math.min(20, r.combo - 1)));
      r.earned += value;
      emit(r, 'break', b, value, { combo: r.combo, depthBonus });
      if (b.art === 'brittle') {
        for (const next of adjacent(r, b)) {
          if (eligible(r, next) && queue.length < entries.length + 32) queue.push([next, b.max * TYPES[b.type][4]]);
        }
      }
      if (b.type === 'rare' || b.type === 'gem') emit(r, 'shard', b);
      if (b.type === 'rare') r.rare = null;
      if (b.type === 'gate') { r.cleared = r.done = true; emit(r, 'gate', b); }
      if (b.type === 'shell') { r.shellOpen = true; emit(r, 'shell', b); }
      if (b.type === 'node' && ++r.nodes === 3) emit(r, 'effect', r.blocks.find(t => t.type === 'core'));
      if (b.type === 'core') { r.win = r.done = true; emit(r, 'win', b); }
      if (direct && ++r.directBreaks % 6 === 0 && has(r, 'shards', 'shard', 'burst', 'splinter')) {
        const next = near(r, b, Infinity)[0];
        if (next && queue.length < entries.length + 32) queue.push([next, r.p.damage * .3 * (r.p.auto || 1)]);
      }
    }
    relay(b, power, b.dead, false);
  }
}

const has = (r, ...names) => names.some(name => r.passives.has(name));
const cap = r => 9 * (r.p.speed || 1);
const control = r => (r.p.control > 24 ? r.p.control - 25 : r.p.control) || 0;

function contact(r, b, nx, ny) {
  r.lastHit = r.time;
  r.hits++;
  const target = mark(r), speed = Math.hypot(r.vx, r.vy), tough = TYPES[b.type][1] >= 3;
  let power = r.p.damage * clamp(.95 + .4 * speed / cap(r), .95, 1.35);
  if (r.material === 0 && r.hits === 1) power *= 1.15;
  if (r.material === 4 && tough) power *= 1.2;
  if (r.material === 6 && target === b) power *= 1.25;
  if (r.material === 7 && b.type === 'core' && !r.coreUsed) { power *= 2; r.coreUsed = true; }
  const queue = [[b, power, true]], auto = r.p.damage * (r.p.auto || 1);
  if (r.p.area > 0) for (const next of adjacent(r, b)) if (eligible(r, next)) queue.push([next, power * r.p.area]);
  if (r.resonanceUntil > r.time) {
    r.resonanceUntil = 0;
    for (const next of near(r, b, 5, t => isRelay(t)).slice(0, 2)) queue.push([next, r.p.damage, false, true]);
  }
  if (r.hits % 5 === 0 && has(r, 'lightning', 'bolt', 'chainLightning')) near(r, b, 3).slice(0, 3).forEach((next, i) => queue.push([next, auto * [.35, .25, .15][i]]));
  if (r.hits % 8 === 0 && has(r, 'drill')) queue.push([r.grid[b.id + W], auto * .8]);
  const rock = !special(b);
  let wear = TYPES[b.type][1] * (r.zone === 0 ? 1.12 : r.zone === 1 ? .76 : r.zone < 4 ? .82 : .64) * (rock && tough ? 1.16 : 1);
  if (r.material === 1 && tough && !r.stoneUsed) { wear--; r.stoneUsed = true; }
  if (r.material === 2 && r.hits % 5 === 0) wear--;
  r.hp = Math.max(0, r.hp - Math.max(0, wear));
  damage(r, queue);
  if (!r.hp) r.done = true;

  const dot = r.vx * nx + r.vy * ny;
  const bounce = r.p.bounce || .48;
  if (dot < 0) {
    // Cleared blocks still make the pick recoil, but much less than solid stone.
    const baseRecoil = b.dead ? .18 : Math.min(.88, bounce + .07);
    const recoil = b.art === 'elastic' ? Math.min(.95, baseRecoil + TYPES[b.type][4]) : baseRecoil;
    r.vx -= (1 + recoil) * dot * nx;
    r.vy -= (1 + recoil) * dot * ny;
  }
  if (!b.dead && Math.abs(nx) < .25 && b.x !== 4.5) r.vx += b.x < 4.5 ? .52 : -.52;
  if (!r.steer && eligible(r, target) && target !== b) {
    const from = Math.atan2(r.vy, r.vx), desired = Math.atan2(target.y - r.y, target.x - r.x);
    const delta = Math.atan2(Math.sin(desired - from), Math.cos(desired - from));
    const limit = (25 + control(r)) * Math.PI / 180;
    const angle = from + clamp(delta, -limit, limit), v = Math.max(2.4, Math.hypot(r.vx, r.vy));
    const vx = Math.cos(angle) * v, vy = Math.sin(angle) * v;
    if (b.dead || vx * nx + vy * ny >= 0) { r.vx = vx; r.vy = vy; }
  }
}

function bound(r) {
  const b = r.p.bounce || .48;
  if (r.x < R || r.x > W - R) { r.x = clamp(r.x, R, W - R); r.vx *= -b; }
  if (r.y < -2 || r.y > r.rows - R) { r.y = clamp(r.y, -2, r.rows - R); r.vy *= -b; }
}

function overlap(r, x, y, skip) {
  for (let row = Math.max(0, Math.floor(y - R)); row <= Math.min(r.rows - 1, Math.floor(y + R)); row++) {
    for (let col = Math.max(0, Math.floor(x - R)); col <= Math.min(W - 1, Math.floor(x + R)); col++) {
      const b = r.grid[row * W + col];
      if (!b || b === skip || b.dead) continue;
      const dx = x - clamp(x, col, col + 1), dy = y - clamp(y, row, row + 1), d = Math.hypot(dx, dy);
      if (d >= R) continue;
      if (d > 0) return [b, dx / d, dy / d, R - d];
      const choices = [[-1, 0, x - col], [1, 0, col + 1 - x], [0, -1, y - row], [0, 1, row + 1 - y]];
      choices.sort((a, z) => a[2] - z[2]);
      const [nx, ny, depth] = choices[0];
      return [b, nx, ny, R + depth];
    }
  }
  return null;
}

function rareTick(r) {
  if (r.rare && r.time >= r.rareUntil) {
    const { block, type, hp, max } = r.rare;
    Object.assign(block, { type, art: artFor(type), hp: Math.max(1, Math.ceil(hp * block.hp / block.max)), max });
    r.rare = null;
  }
  if (r.time < r.rareAt) return;
  r.rareAt = Infinity;
  const choices = near(r, r, 6, b => !special(b) && b.y >= r.y - 1 && dist(r, b) > 1.2);
  const block = choices[Math.floor(r.rareRoll * choices.length)];
  if (!block) return;
  r.rare = { block, type: block.type, hp: block.hp, max: block.max };
  block.type = 'rare';
  block.art = artFor('rare');
  block.hp = block.max = blockHp(r.zone, 'rare');
  r.rareUntil = r.time + 8;
}

function tick(r) {
  r.time += H;
  r.cooldown = Math.max(0, r.cooldown - H);
  if (r.target !== null && (r.time >= r.targetUntil || !eligible(r, mark(r)))) r.target = null;
  if (r.time - r.lastBreak > 2.5) r.combo = 0;
  rareTick(r);
  if (has(r, 'drone') && r.time >= r.droneAt) {
    const target = eligible(r, mark(r)) ? mark(r) : near(r, r, 6, isDeposit)[0];
    if (target) { r.droneAt = r.time + 6; damage(r, [[target, r.p.damage * .6 * (r.p.auto || 1)]]); }
  }
  const limit = cap(r);
  const target = mark(r);
  const direction = r.steer || (target ? clamp((target.x - r.x) * .7, -.6, .6) : 0);
  const desiredX = r.steer ? direction * (r.p.lateral ?? 3.4) : direction * 5;
  const response = r.steer ? 15 : r.time < r.brakeUntil ? 13 : target ? 5 : 4;
  r.vx += (desiredX - r.vx) * (1 - Math.exp(-H * response));
  r.vy += G * H;
  const speed = Math.hypot(r.vx, r.vy);
  if (speed > limit) { r.vx *= limit / speed; r.vy *= limit / speed; }
  r.x += r.vx * H;
  r.y += r.vy * H;
  r.angle = (r.angle + H * (3 + speed * .65)) % (Math.PI * 2);
  bound(r);
  const hit = overlap(r, r.x, r.y);
  if (hit) {
    const [b, nx, ny, depth] = hit;
    r.x += nx * (depth + .00001);
    r.y += ny * (depth + .00001);
    if (r.released !== b) contact(r, b, nx, ny);
    else if (r.vx * nx + r.vy * ny < 0) { r.vx += nx; r.vy += ny; }
    r.released = b;
  } else r.released = null;
  r.deepest = Math.max(r.deepest, Math.floor(r.y));
  checkpoint(r, r.y);
  if (r.done) return;
  if (r.time - r.lastHit >= 2 && Math.hypot(r.vx, r.vy) < 1.1) {
    const target = near(r, r, Infinity)[0];
    if (!target) { r.done = true; return; }
    const dx = target.x - r.x;
    r.vx = Math.abs(dx) > .3 ? 5 * Math.sign(dx) : (++r.recovery % 2 ? 4 : -4);
    r.vy = -7;
    r.lastHit = r.time;
    emit(r, 'effect', r);
  }
  if (r.time + 1e-8 >= RUN_LIMIT || !r.remaining) r.done = true;
}

function step(r, dt) {
  if (r.done || !Number.isFinite(dt) || dt <= 0) return r;
  r.carry += dt;
  while (r.carry + 1e-10 >= H && !r.done) {
    r.carry = Math.max(0, r.carry - H);
    tick(r);
  }
  return r;
}

function aim(r, id) {
  if (r.done || id == null || !eligible(r, r.grid[id])) return false;
  r.target = r.grid[id].id;
  r.targetUntil = r.time + 3;
  return true;
}

function steer(r, direction) {
  if (r.steer && !direction) r.brakeUntil = r.time + .22;
  r.steer = Math.sign(direction);
}

function cast(r) {
  if (r.done || r.cooldown > 1e-9) return false;
  switch (r.active) {
    case 'turn': case 'redirect': case 'reversal': case 'dash': {
      const target = mark(r), a = target ? Math.atan2(target.y - r.y, target.x - r.x) : Math.PI / 2;
      const v = Math.max(5, Math.hypot(r.vx, r.vy));
      r.vx = Math.cos(a) * v; r.vy = Math.sin(a) * v;
      r.cooldown = 12;
      break;
    }
    case 'burst':
      damage(r, near(r, r, 2).map(b => [b, r.p.damage * .6]));
      r.cooldown = 18;
      break;
    case 'resonance': case 'resonate': case 'resonant':
      r.resonanceUntil = r.time + 4;
      r.cooldown = 20;
      break;
    default: return false;
  }
  emit(r, 'effect', r);
  return true;
}

module.exports = { createRun, step, aim, steer, cast };

},
"./render.cjs": function(module,exports,require){
'use strict';

const { ZONES, MATERIALS } = require('./data.cjs');
const TILE = 32, COLS = 9, WORLD = TILE * COLS, TAU = Math.PI * 2;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
function hash(n) {
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return (n ^ (n >>> 16)) >>> 0;
}
function random(seed) {
  return (n) => hash(seed + n * 131) / 4294967296;
}
function mix(a, b, t) {
  const u = parseInt(a.slice(1), 16), v = parseInt(b.slice(1), 16);
  return '#' + [16, 8, 0].map(s => {
    const x = (u >> s) & 255, y = (v >> s) & 255;
    return Math.round(x + (y - x) * t).toString(16).padStart(2, '0');
  }).join('');
}

// Light-to-dark ramps are kept separate for loose ground, bedrock, deposits, and the surface cap.
const BIOMES = [
  { earth: ['#aa7951','#916040','#774b35','#5b382b'], stone: ['#a39c8b','#858378','#706d64','#53544e'], ore: ['#ffe2a6','#f3ad69','#ce7246','#793e31'], chain: '#d8a2ff', cap: ['#b2dc62','#80af49','#548237','#355c31'], cave: '#262521', sky: ['#527ca5','#9ebfc0','#f4c38e'], ridge: ['#81948d','#61796e','#3a6254','#244739'], feature: 'roots' },
  { earth: ['#b6bca0','#999f88','#7f8572','#646b5b'], stone: ['#d3d5bb','#b0b6a2','#969e8d','#727c71'], ore: ['#fff8dd','#e3efa9','#a8ca82','#5c8058'], chain: '#c9ffe1', cap: ['#c5de92','#92b166','#65864f','#4b653e'], cave: '#2c3734', sky: ['#587992','#9bb9bb','#e1e3ba'], ridge: ['#9dac9b','#768d82','#4f7368','#364f49'], feature: 'dripstone' },
  { earth: ['#976c57','#7c5145','#653e38','#4d2e30'], stone: ['#96918b','#766f6f','#60595e','#443f4b'], ore: ['#ffdcb4','#dca58a','#b77660','#6b453a'], chain: '#ff9467', cap: ['#e2ab6a','#ae7950','#82513e','#57362e'], cave: '#2c2129', sky: ['#5b577b','#ba8793','#faca99'], ridge: ['#aa8586','#8c666d','#654c59','#4b383f'], feature: 'rust' },
  { earth: ['#ceaa68','#b4874e','#956b42','#745037'], stone: ['#deba7c','#bc925a','#9d784f','#7d5b3e'], ore: ['#fffaaf','#ffdb53','#d99c29','#93601e'], chain: '#ffb058', cap: ['#f5d490','#d9aa65','#a8804b','#805d3c'], cave: '#3b2c26', sky: ['#796e9b','#cea29b','#f4cc8c'], ridge: ['#bb9693','#a67a76','#865e5d','#63464b'], feature: 'sands' },
  { earth: ['#637e89','#4b626f','#374e60','#273849'], stone: ['#869dab','#657e8c','#4f6576','#3a4b60'], ore: ['#edffff','#8cf4f4','#4bcacc','#27828e'], chain: '#6be6ff', cap: ['#d4f5ff','#9dc6d8','#74a1b7','#567485'], cave: '#192a3a', sky: ['#405e96','#759bc2','#cad7e2'], ridge: ['#859dbd','#657f9e','#456581','#304664'], feature: 'ice' },
  { earth: ['#866f9f','#6b5385','#533d6c','#412c53'], stone: ['#9d87ab','#806993','#675279','#4f3d63'], ore: ['#ffe6ff','#f2a8ff','#bb6aea','#7645a9'], chain: '#ff92f0', cap: ['#edb7ff','#b586e3','#8963bf','#594086'], cave: '#2b203e', sky: ['#493968','#896da7','#e7a6bb'], ridge: ['#ac86a8','#8e6e9e','#664883','#493760'], feature: 'geode' },
  { earth: ['#a95047','#773e3f','#653238','#4d2931'], stone: ['#8b6a6e','#6e4f59','#563f4e','#392e41'], ore: ['#fff0a3','#ff9e61','#ea603e','#973d41'], chain: '#ff7853', cap: ['#ffad65','#c86a49','#943e36','#682b2e'], cave: '#32202a', sky: ['#3d3049','#8b4e60','#fca36b'], ridge: ['#a35f68','#834951','#653647','#4c2938'], feature: 'lava' }
];

for (const biome of BIOMES) for (const ramp of ['earth', 'stone', 'ore', 'cap']) {
  biome[ramp] = biome[ramp].map(color => {
    const n = parseInt(color.slice(1), 16);
    const rgb = [n >> 16, (n >> 8) & 255, n & 255];
    const luma = rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
    return '#' + rgb.map(v => Math.round(clamp(luma + (v - luma) * 1.24, 0, 255)).toString(16).padStart(2, '0')).join('');
  });
}

const rect = (c, color, x, y, w = 1, h = 1) => {
  c.fillStyle = color;
  c.fillRect(x, y, w, h);
};
// Rasterize silhouettes in source pixels instead of antialiasing their diagonals.
function shape(c, color, v) {
  const n = v.length, ys = v.filter((_, i) => i % 2);
  for (let y = Math.min(...ys); y < Math.max(...ys); y++) {
    const edges = [];
    for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
      const a = v[i + 1], b = v[j + 1], yy = y + .5;
      if ((a > yy) !== (b > yy)) edges.push(v[i] + (v[j] - v[i]) * (yy - a) / (b - a));
    }
    edges.sort((a, b) => a - b);
    for (let i = 0; i + 1 < edges.length; i += 2) {
      const x = Math.round(edges[i]), end = Math.round(edges[i + 1]);
      if (end > x) rect(c, color, x, y, end - x);
    }
  }
}
function stroke(c, color, points, width = 1) {
  for (let i = 2; i < points.length; i += 2) {
    const x = points[i - 2], y = points[i - 1], dx = points[i] - x, dy = points[i + 1] - y;
    const steps = Math.max(1, Math.abs(dx), Math.abs(dy));
    for (let s = 0; s <= steps; s++) rect(c, color, Math.round(x + s * dx / steps), Math.round(y + s * dy / steps), width, width);
  }
}
function pixels(c, colors, x, y, rows) {
  for (let j = 0; j < rows.length; j++) for (let i = 0; i < rows[j].length; i++) {
    const color = colors[rows[j][i]];
    if (color) rect(c, color, x + i, y + j);
  }
}

const chip = ['.ss..','sHms.','smbbs','.bds.','..s..'];
const knot = ['..ss..','.sHHs.','sHmmms','smbdds','.sdds.','..s...'];
const fleck = ['.ss','sHm','.d.'];
function grains(c, colors, seed, soft, feature) {
  const rnd = random(seed), [light, mid, base, dark] = colors;
  rect(c, soft ? mid : base, 0, 0, TILE, TILE);
  if (!soft) {
    const patches = [
      [0,0,13,0,10,5,4,6,0,11], [14,0,27,0,32,5,32,9,24,7,18,8,11,5],
      [0,14,7,9,14,11,19,17,14,20,7,19,4,24,0,23], [19,11,26,10,32,13,32,25,26,23,18,17],
      [0,28,8,25,16,24,21,28,26,29,25,32,0,32], [18,22,23,20,28,24,32,26,32,32,24,31]
    ];
    c.save();
    if (rnd(1) > .5) { c.translate(TILE, 0); c.scale(-1, 1); }
    if (rnd(2) > .5) { c.translate(0, TILE); c.scale(1, -1); }
    patches.forEach((v, i) => {
      const tone = rnd(i + 11);
      shape(c, tone > .77 ? light : tone > .34 ? mid : dark, v);
      if (tone > .34) stroke(c, tone > .77 ? mid : mix(mid, light, .5), v.slice(0, 6));
    });
    c.restore();
  }
  const tones = soft ? [light, base, dark, mix(light, mid, .5), base] : [light, dark, mid, base, mix(dark, base, .5)];
  const underside = soft ? mix(dark, '#110c10', .22) : dark;
  for (let i = 0; i < (soft ? 91 : 61); i++) {
    const k = i * 7 + 100, x = Math.floor(rnd(k) * TILE), y = Math.floor(rnd(k + 1) * TILE);
    const r = rnd(k + 2), w = r > .7 ? 2 + Math.floor(rnd(k + 3) * 4) : 1;
    rect(c, tones[Math.floor(rnd(k + 4) * tones.length)], x, y, w, 1 + (r > .88 ? 1 : 0));
    if (r > .88) rect(c, underside, x + 1, y + 2, w - 1);
  }
  if (soft && feature === 'roots') for (let i = 0; i < 6; i++) {
    const x = Math.floor(rnd(881 + i) * 29), y = 5 + Math.floor(rnd(891 + i) * 24);
    pixels(c, { s: dark, H: light, m: i % 2 ? '#917761' : mid, d: underside }, x, y, fleck);
  }
  if (feature === 'sands' || feature === 'rust') {
    for (let i = 0; i < 5; i++) {
      const x = Math.floor(rnd(902 + i) * 27), y = 2 + i * 7;
      stroke(c, dark, [x, y, x + 5, y, x + 8, y + 1, x + 12, y + 1]);
      stroke(c, light, [x, y - 1, x + 5, y - 1, x + 8, y, x + 12, y]);
    }
  }
  // Subtle contact shading, not an inset: all edge pixels remain opaque terrain.
  rect(c, mix(light, mid, .69), 0, 0, TILE);
  for (let i = 0; i < 6; i++) rect(c, light, Math.floor(rnd(714 + i) * 30), 0, 2);
  rect(c, mix(base, dark, .63), 0, 31, 32);
  rect(c, mix(base, dark, .70), 31, 1, 1, 31);
}
function cap(c, colors, earth, seed, feature) {
  const rnd = random(seed), [a, b, d, e] = colors;
  for (let i = 0; i < 32;) {
    const w = 1 + Math.floor(rnd(i + 17) * 4), h = (i === 0 || i + w >= 32) ? 5 : 4 + Math.floor(rnd(i) * 6);
    rect(c, e, i, 0, w, h + 1);
    rect(c, d, i, 0, w, h - 1);
    rect(c, b, i, 0, w, 3 + Math.floor(rnd(i + 64) * 2));
    rect(c, a, i, 0, w, 1 + Math.floor(rnd(i + 30) * 2));
    if (h > 6 && feature === 'roots') rect(c, earth[3], i + (w > 1 ? 1 : 0), h + 1, 1, Math.floor(rnd(i + 95) * 4));
    i += w;
  }
  for (let i = 0; i < 26; i++) rect(c, i % 3 ? b : e, Math.floor(rnd(510 + i) * 32), 1 + Math.floor(rnd(610 + i) * 4));
}
function deposit(c, palette, seed, feature, rare) {
  const rnd = random(seed), [H, m, b, d] = palette;
  const colors = { H, m, b, d, s: mix(d, '#16131d', .56) };
  for (let i = 0; i < 9; i++) {
    const col = i % 3, row = Math.floor(i / 3), x = 1 + col * 10 + Math.floor(rnd(i + 32) * 4), y = 2 + row * 10 + Math.floor(rnd(i + 42) * 4);
    if (i === 4 && rare) continue;
    const crystal = feature === 'ice' || feature === 'geode' || feature === 'lava';
    const v = (crystal && i % 2 === 0) ? ['..H..','.sHH.','.sHbs','sHmms','smbds','.dds.','..s..'] : rnd(i + 76) > .55 ? knot : i % 3 ? chip : fleck;
    pixels(c, colors, x, y, v);
    if (i % 3) pixels(c, colors, x - 2, y + 6, fleck);
  }
  if (rare) pixels(c, { ...colors, H:'#fff7ed', s:'#352047' }, 9, 6, [
    '.....ss......','....sHHs.....','...sHHHms....','..sHHHmbds...','.sHHmmbbds...','sHHmmbbdds...',
    'sHmmbbddds...','sHmmbddds....','smbbbdds.....','.sbbdds......','..sdds.......','...ss........'
  ]);
}
function chain(c, palette, color, seed) {
  const [a,,,d] = palette, rnd = random(seed);
  const fissure = [0,22,6,22,9,17,13,17,17,12,22,12,26,7,31,7];
  if (rnd(4) > .5) { c.translate(32, 0); c.scale(-1, 1); }
  stroke(c, '#231d28', fissure, 4);
  stroke(c, color, fissure, 2);
  stroke(c, mix(color, '#fff0d9', .65), fissure);
  stroke(c, d, [10,0,10,6,14,10,14,16], 2);
  stroke(c, a, [12,2,12,6,16,10,16,13]);
  stroke(c, '#231d28', [18,16,18,21,23,26,23,31], 2);
  stroke(c, color, [18,17,18,21,23,26]);
  pixels(c, { H: '#fff3d4', m: color, d, b: color, s: '#2f2028' }, 6, 14, knot);
  pixels(c, { H: '#fff3d4', m: color, d, b: color, s: '#2f2028' }, 23, 3, chip);
}
function relic(c, type, color, locked) {
  const dark = mix(color, '#201720', .77), base = mix(color, '#241a25', .48), bright = mix(color, '#fff5dc', .6);
  shape(c, '#231b25', [0,4,6,4,6,0,26,0,26,4,32,4,32,28,27,28,27,32,5,32,5,28,0,28]);
  shape(c, base, [1,6,7,6,7,1,25,1,25,6,31,6,31,26,26,26,26,31,6,31,6,26,1,26]);
  const frame = [2,24,2,7,8,7,8,2,24,2,24,7,29,7,29,24,24,24,24,29,8,29,8,24,2,24];
  stroke(c, dark, frame, 2);
  stroke(c, color, frame);
  for (const [x, y] of [[4,9],[26,9],[4,21],[26,21],[10,4],[20,4],[10,26],[20,26]]) {
    rect(c, dark, x, y, 2, 2);
    rect(c, bright, x, y);
  }
  if (locked || type === 'shell') {
    rect(c, '#211c28', 9, 9, 14, 14);
    rect(c, dark, 11, 11, 10, 10);
    pixels(c, { a: bright, b: color, d: dark }, 12, 10, [
      '..aaaa..','.ab..ba.','.a....a.','abbbbbba','abbddbbb','abd..dbb','abbddbbb','.bbbbbb.'
    ]);
    if (type === 'shell') for (const x of [6, 25]) rect(c, bright, x, 12, 2, 7);
  } else {
    const gem = type === 'core' ? [16,5,25,11,25,20,16,27,7,20,7,11] : type === 'gate' ? [16,7,23,12,23,22,9,22,9,12] : [16,8,23,16,16,24,9,16];
    shape(c, '#201720', gem);
    shape(c, color, [16,9,22,15,20,20,16,23,11,19,10,15]);
    shape(c, bright, [16,9,10,15,14,18,17,15]);
    shape(c, base, [14,18,17,15,22,15,20,20,16,23]);
    rect(c, '#fff6db', 15, 13, 2);
  }
}

function fir(c, x, y, h, color, lit, snow) {
  const w = Math.round(h * .28);
  rect(c, color, x - 1, y - 8, 3, 8);
  for (let j = 2; j >= 0; j--) {
    const top = y - h + Math.round(j * h * .21), b = Math.round(w * (.64 + j * .18));
    shape(c, color, [x,top,x+b,top + Math.round(h * .5),x+b-3,top + Math.round(h * .56),x-b,top + Math.round(h * .53)]);
    shape(c, lit, [x,top,x,top + Math.round(h * .29),x-b+2,top + Math.round(h * .47)]);
    if (snow) shape(c, snow, [x,top+1,x+Math.ceil(b*.7),top+Math.floor(h*.37),x-1,top+Math.floor(h*.26),x-b+3,top+Math.floor(h*.39)]);
  }
}
function broadleaf(c, x, y, h, color, lit) {
  rect(c, '#55463b', x - 2, y - h + 7, 5, h - 7);
  rect(c, '#87705a', x - 2, y - h + 11, 1, h - 11);
  const w = Math.round(h * .37);
  shape(c, color, [x-w-2,y-h+14,x-w-2,y-h+7,x-w+4,y-h+7,x-w+4,y-h+2,x+w-5,y-h+2,x+w-5,y-h+6,x+w,y-h+6,x+w,y-h+16,x+w-4,y-h+16,x+w-4,y-h+20,x-w,y-h+20,x-w,y-h+14]);
  rect(c, lit, x - w + 4, y - h + 3, w + 7, 4);
  rect(c, lit, x - w, y - h + 8, w + 1, 4);
  rect(c, lit, x + 2, y - h + 11, 5, 2);
}
function crystal(c, x, y, h, color, dark, lean = 0) {
  const w = Math.max(2, Math.floor(h * .18)), tip = x + lean;
  shape(c, dark, [tip,y-h,tip+w,y-h+5,x+w,y,x-w,y,tip-w,y-h+5]);
  shape(c, color, [tip,y-h,tip-w,y-h+5,x-w,y-1,x+1,y-4,tip+1,y-h+4]);
  if (h > 10) stroke(c, mix(color,'#ffffff',.42), [tip,y-h+2,tip-1,y-h+5,x-w+1,y-5]);
}
function cloud(c, x, y, w, a, b) {
  rect(c, b, x, y + 5, w, 6);
  rect(c, a, x + 4, y + 3, w - 10, 5);
  rect(c, a, x + Math.floor(w * .29), y, Math.ceil(w * .39), 7);
  rect(c, b, x + Math.floor(w * .52), y + 3, Math.ceil(w * .24), 2);
  rect(c, a, x - 9, y + 8, 9, 2);
  rect(c, b, x + w - 7, y + 10, 14, 2);
}
function lantern(c, x, y) {
  rect(c, '#37262b', x + 1, y - 2, 3, 9);
  rect(c, '#412c2a', x, y, 5, 5);
  rect(c, '#df974e', x + 1, y + 1, 3, 3);
  rect(c, '#fff4af', x + 1, y + 1, 2, 2);
}
function surface(c, biome, id, preview) {
  const [hi, med, low] = biome.sky, [far, mid, near, front] = biome.ridge;
  const rnd = random(211 + id * 721), ground = preview ? 106 : 160;
  for (let y = 0; y < ground; y += 2) {
    const t = y / ground;
    rect(c, t < .63 ? mix(hi, med, t / .63) : mix(med, low, (t - .63) / .37), 0, y, WORLD, 2);
  }
  const sunX = preview ? 179 : 157, sunY = ground - (preview ? 68 : 54);
  for (const [r, color] of [[33,mix(med,low,.5)],[27,mix(med,low,.7)],[21,mix(low,'#fff6c8',.36)],[15,mix(low,'#fff6c8',.84)]]) {
    for (let y = -r; y < r; y++) {
      const dx = Math.floor(Math.sqrt(r * r - y * y));
      if (dx) rect(c, color, sunX - dx, sunY + y, dx * 2);
    }
  }
  for (let i = 0; i < 35; i++) {
    const x = Math.floor(rnd(9 + i * 2) * WORLD), y = Math.floor(rnd(10 + i * 2) * (ground - 18));
    if (y < ground - 42 && Math.hypot(sunX - x, sunY - y) > 37) rect(c, mix(med,'#fff9d6',.55), x, y, i % 9 ? 1 : 2);
  }
  cloud(c, 22, ground - 76, 63, mix(med,low,.59), mix(med,low,.24));
  cloud(c, 218, ground - 64, 42, mix(med,low,.75), mix(med,low,.38));
  cloud(c, 122, ground - 47, 42, mix(med,low,.88), mix(med,low,.5));
  cloud(c, 58, ground - 45, 37, mix(med,low,.76), mix(med,low,.41));
  const alpine = biome.feature === 'ice' || biome.feature === 'dripstone';
  for (let layer = 0; layer < 3; layer++) {
    const y = ground - [30, 11, 3][layer], step = 27 + layer * 9, color = [far, mid, near][layer];
    const v = [0, ground];
    for (let x = -step; x <= WORLD + step; x += step) {
      const i = x / step + 1, height = (i % 2 ? 18 : 6) + Math.floor(rnd(layer * 53 + i + 100) * (30 - layer * 6));
      v.push(x + Math.floor(rnd(layer * 53 + i + 330) * 12), y - height);
    }
    shape(c, color, [...v, WORLD, ground]);
    for (let j = 4; j < v.length - 2; j += 4) {
      const [x0, y0, x1, y1, x2, y2] = v.slice(j - 2, j + 4);
      if (y1 < y2 && y1 < y0) {
        shape(c, mix(color, hi, .25), [x1,y1,x2,y2,x1+9,y2+15,x1+11,y1+14]);
        if (alpine || layer === 0) shape(c, mix(color, low, alpine ? .57 : .29), [x1,y1,x1-9,y1+13,x1-3,y1+11,x1+2,y1+17,x1+5,y1+12,x1+11,y1+13]);
      }
    }
  }
  for (let i = 0; i < 36; i++) {
    const x = Math.floor(rnd(301 + i * 9) * WORLD), h = 6 + Math.floor(rnd(304 + i * 9) * 22), y = ground - Math.floor(rnd(305 + i * 9) * 6);
    if (preview && x > 86 && x < 198 && i % 3 !== 0) continue;
    if (biome.feature === 'sands') {
      shape(c, near, [x,y-h,x+4,y-h-1,x+9,y-5,x+12,y,x-5,y]);
      rect(c, mid, x + 1, y - h + 4, 3, h - 8);
    } else if (biome.feature === 'geode' || biome.feature === 'lava') {
      crystal(c, x, y, h, mix(near, biome.cap[1], .45), front, i % 2 ? -4 : 4);
    } else fir(c, x, y, h, front, near, biome.feature === 'ice' ? mix(near, biome.cap[1], .8) : null);
  }
  if (biome.feature === 'roots' || biome.feature === 'rust') {
    broadleaf(c, 18, ground, 31, front, mix(near, biome.cap[2], .32));
    broadleaf(c, 267, ground + 1, 37, front, mix(near, biome.cap[2], .34));
  } else if (alpine) {
    fir(c, 14, ground, 38, front, near, biome.feature === 'ice' ? biome.cap[1] : null);
    fir(c, 263, ground, 43, front, near, biome.feature === 'ice' ? biome.cap[1] : null);
  }
  const postX = preview ? 48 : 56;
  // The expedition's wooden hoist and its lanterns frame the open drop zone.
  rect(c, '#29272b', postX, ground - 30, 5, 30);
  rect(c, '#9e6648', postX + 1, ground - 27, 2, 27);
  rect(c, '#29272b', postX + 21, ground - 30, 5, 30);
  rect(c, '#83543e', postX + 22, ground - 28, 2, 28);
  rect(c, '#36272a', postX - 3, ground - 33, 33, 5);
  rect(c, '#b37b4d', postX - 1, ground - 32, 30, 2);
  stroke(c, '#7c503e', [postX+4,ground-20,postX+11,ground-27], 2);
  rect(c, '#c6a37a', postX + 13, ground - 27, 1, 16);
  rect(c, '#4b3830', postX + 7, ground - 9, 13, 9);
  rect(c, '#a2794e', postX + 7, ground - 9, 13, 2);
  rect(c, '#e3b571', postX + 12, ground - 7, 3, 2);
  lantern(c, postX + 18, ground - 26);
  const signX = preview ? 231 : 219;
  rect(c, '#4c362d', signX + 6, ground - 15, 3, 15);
  rect(c, '#704631', signX, ground - 19, 17, 9);
  rect(c, '#c08b58', signX, ground - 19, 17, 2);
  pixels(c, { l: '#ffdf93' }, signX + 5, ground - 17, ['..l..','..l..','l.l.l','.lll.','..l..']);
  lantern(c, signX + 22, ground - 9);
  for (let i = 0; i < 36; i++) {
    const x = Math.floor(rnd(600 + i) * WORLD), h = 1 + Math.floor(rnd(645 + i) * 4);
    if (x > 120 && x < 170) continue;
    rect(c, biome.cap[i % 4], x, ground - h, i % 3 ? 1 : 2, h);
    if (i % 5 === 0) rect(c, i % 2 ? biome.ore[0] : '#ffe5a0', x - 1, ground - h - 1, 2);
  }
}

const CAVE_ROWS = 15, CAVE_HEIGHT = CAVE_ROWS * TILE;
function cave(c, biome, id) {
  const { cave: base, stone, feature, ore } = biome, rnd = random(787 + id * 1579);
  const hollow = mix(base, '#080d18', .53), seam = mix(base, '#040711', .36);
  const wall = mix(base, stone[2], .18), rim = mix(base, stone[1], .32), light = mix(rim, ore[1], .31);
  rect(c, base, 0, 0, WORLD, CAVE_HEIGHT);
  // Dark back strata are continuous across removed tiles, not a second checkerboard.
  for (let y = -24; y < CAVE_HEIGHT + 22; y += 24) {
    const i = ((y / 24) + 20) % 20;
    const v = [], bottom = [];
    for (let x = 0; x <= WORLD; x += 16) v.push(x, y + Math.floor(rnd(i * 83 + x) * 15));
    for (let j = v.length - 2; j >= 0; j -= 2) bottom.push(v[j], v[j + 1] + 10);
    shape(c, wall, [...v, ...bottom]);
    stroke(c, seam, v, 2);
    stroke(c, rim, v.map((p, j) => j % 2 ? p + 2 : p));
  }
  for (let i = 0; i < 1250; i++) {
    const k = 443 + i * 5, x = Math.floor(rnd(k) * WORLD), y = Math.floor(rnd(k + 1) * CAVE_HEIGHT);
    rect(c, i % 6 === 0 ? rim : i % 3 ? seam : wall, x, y, 1 + Math.floor(rnd(k + 2) * 6), 1 + (i % 8 === 0 ? 1 : 0));
  }
  for (let i = 0; i < 31; i++) {
    const k = 8323 + i * 23, x = 5 + Math.floor(rnd(k) * (WORLD - 10)), y = 10 + Math.floor(rnd(k + 1) * (CAVE_HEIGHT - 45));
    const w = 14 + Math.floor(rnd(k + 2) * 34), h = 7 + Math.floor(rnd(k + 3) * 12);
    shape(c, rim, [x-w,y+6,x-w+9,y-h,x+6,y-h,x+w,y,x+w-2,y+h,x-w+6,y+h+2]);
    shape(c, seam, [x-w+2,y+5,x-w+11,y-h+1,x+5,y-h+1,x+w-3,y,x+w-5,y+h,x-w+7,y+h]);
    shape(c, hollow, [x-w+6,y+4,x-w+14,y-h+3,x+4,y-h+3,x+w-6,y+1,x+w-10,y+h-2,x-w+8,y+h-3]);
    if (feature === 'roots') {
      const root = mix(base, '#a36646', .72);
      for (let j = -1; j <= 1; j++) {
        const l = j * 7;
        stroke(c, root, [x+l,y-h-6,x+l,y-h+3,x+l+3,y-h+8,x+l+2,y-h+13,j*3+x+l+4,y-h+19]);
        rect(c, light, x + l, y - h, 1, 4);
      }
      if (i % 3 === 0) {
        rect(c, rim, x + 4, y + h - 4, 2, 5);
        rect(c, '#814a3c', x + 1, y + h - 6, 8, 3);
        rect(c, '#b6815c', x + 2, y + h - 6, 4);
      }
    } else if (feature === 'dripstone' || feature === 'sands' || feature === 'rust') {
      for (let j = -2; j <= 2; j++) {
        const sz = Math.floor(rnd(k + 6 + j) * h), xx = x + j * 5, yy = y - h + 1;
        shape(c, wall, [xx-3,yy,xx+4,yy,xx+2,yy+sz,xx+1,yy+sz+3]);
        stroke(c, rim, [xx-2,yy,xx+1,yy+sz]);
      }
      stroke(c, light, [x-w+9,y+h+1,x-4,y+h+1,x+3,y+h-1,x+w-6,y+h-1]);
    } else {
      for (let j = -1; j <= 1; j++) {
        const sz = 6 + Math.floor(rnd(k + 8 + j) * h);
        crystal(c, x + j * 7, y + h, sz, mix(rim, ore[1], .31), mix(base, ore[3], .48), j * 5);
      }
      if (feature === 'lava') stroke(c, mix(base, ore[2], .63), [x-w+9,y+h-1,x-8,y+h-1,x+3,y+h+2,x+w-5,y+h+2], 2);
    }
  }
  for (let i = 0; i < 188; i++) {
    const x = Math.floor(rnd(371 + i * 29) * WORLD), y = Math.floor(rnd(389 + i * 29) * CAVE_HEIGHT);
    rect(c, i % 5 === 0 ? light : rim, x, y, i % 6 === 0 ? 3 : 1);
  }
}

const materialPalettes = {
  clay: ['#db997d','#ad6b58','#985844','#693d39'],
  slate: ['#879eb1','#5c7287','#48596e','#303d52'],
  granite: ['#c3aea9','#8f7778','#766569','#51444d'],
  coal: ['#746e80','#504b59','#423d49','#302934'],
  copper: ['#768f85','#536f64','#435c55','#324541'],
  elastic: ['#a6c970','#75994f','#5b7d43','#3b563e'],
  brittle: ['#c1e3e3','#83abaa','#699292','#476d76'],
  abrasive: ['#ceb074','#a4834c','#896b40','#5c4935'],
  gem: ['#9877aa','#69547e','#554565','#3d304c'],
  cache: ['#8e817d','#6d615f','#584c50','#3d333c']
};
function material(c, type, palette, seed, biome) {
  const [light, mid, base, dark] = palette, rnd = random(seed);
  grains(c, palette, seed, type === 'clay' || type === 'elastic');
  switch (type) {
    case 'clay':
    case 'slate':
    case 'elastic':
      for (let i = 0; i < 4; i++) {
        const x = 1 + Math.floor(rnd(22 + i) * 7), y = 4 + i * 7;
        const line = type === 'clay' ? [x,y,x+6,y+1,x+13,y+1,x+19,y-1]
          : type === 'slate' ? [x-7,y+3,x+4,y,x+19,y-4,x+28,y-4]
          : [x-2,y,x+3,y,x+6,y+2,x+10,y+2,x+14,y-1,x+19,y-1,x+23,y+1];
        stroke(c, dark, line, type === 'elastic' ? 3 : 2);
        stroke(c, light, line.map((p, j) => j % 2 ? p - 1 : p));
      }
      break;
    case 'granite':
    case 'abrasive':
      for (let i = 0; i < 36; i++) {
        const x = 1 + Math.floor(rnd(i * 3 + 53) * 29), y = 1 + Math.floor(rnd(i * 3 + 54) * 29);
        if (type === 'granite') rect(c, [light, mix(light, biome.ore[0], .35), dark, mix(dark, biome.cave, .5)][i % 4], x, y, i % 3 ? 2 : 1, i % 4 ? 1 : 2);
        else pixels(c, { H: light, m: mid, d: dark, s: base }, x, y, ['.H.','Hmd','.dd']);
      }
      break;
    case 'coal':
      deposit(c, ['#777082','#403b49','#25222e','#15131e'], seed, 'geode', false);
      break;
    case 'copper':
      deposit(c, ['#ffcc91','#dd8c57','#ac5538','#633535'], seed, 'rust', false);
      break;
    case 'brittle': {
      const x = 13 + Math.floor(rnd(44) * 7);
      const cracks = [[x,1,x-3,8,x+1,13,x-4,21,x-2,30], [1,11,7,14,x+1,13,26,17,30,16], [x-4,21,6,24,3,29], [x+1,13,24,7,29,6]];
      for (const line of cracks) {
        stroke(c, light, line.map((p, j) => j % 2 ? p + 1 : p));
        stroke(c, dark, line);
      }
      break;
    }
    case 'gem':
      pixels(c, { s: '#312041', H: '#d9fff8', m: '#64ded1', b: '#338c9f', d: '#315976' }, 9 + Math.floor(rnd(17) * 4), 8, [
        '...ssssss...', '..sHHHHmms..', '.sHHHHmmbbs.', 'smmmmmbbbdds', '.sHmmmbbdds.', '..sHmmbdds..',
        '...sHbdds...', '....sbds....', '.....ss.....'
      ]);
      pixels(c, { H: '#d9fff8' }, 22, 6, ['.H.', 'HHH', '.H.']);
      pixels(c, { H: '#64ded1' }, 6, 20, ['.H.', 'HHH', '.H.']);
      break;
    case 'cache': {
      const x = 5 + Math.floor(rnd(17) * 3);
      shape(c, '#312331', [x,24,x,13,x+3,9,x+17,9,x+20,13,x+20,24]);
      rect(c, '#c48149', x+2, 13, 16, 5);
      rect(c, '#e8b26a', x+4, 10, 12, 3);
      rect(c, '#885239', x+2, 19, 16, 4);
      for (const strap of [x+3, x+15]) rect(c, '#e5b367', strap, 13, 2, 10);
      rect(c, '#ffe39b', x+8, 16, 4, 5);
      rect(c, '#614337', x+9, 18, 2, 2);
      break;
    }
  }
}

const textureBank = [];
const types = ['soft', 'hard', 'ore', 'chain', 'rare', 'gate', 'shell', 'node', 'core', 'nodeLocked', 'coreLocked', 'repair', 'checkpoint'];
const caps = ['soft', 'hard', 'ore', 'rare'];
const materials = Object.keys(materialPalettes);
const atlasRows = types.concat(caps, materials);
const typeIndex = Object.fromEntries([
  ...types.map((type, i) => [type, i]),
  ...materials.map((type, i) => [type, types.length + caps.length + i])
]);
const cappedIndex = Object.fromEntries(caps.map((type, i) => [type, types.length + i]));
const VARIANTS = 5;
function cacheBiome(id, makeCanvas) {
  if (textureBank[id]) return textureBank[id];
  const biome = BIOMES[id];
  const atlas = makeCanvas(VARIANTS * TILE, atlasRows.length * TILE), a = atlas.getContext('2d');
  for (let i = 0; i < atlasRows.length; i++) for (let v = 0; v < VARIANTS; v++) {
    const type = atlasRows[i], seed = 919 + id * 301 + v * 251;
    a.save();
    a.beginPath();
    a.rect(v * TILE, i * TILE, TILE, TILE);
    a.clip();
    a.translate(v * TILE, i * TILE);
    if (i >= types.length + caps.length) {
      const palette = materialPalettes[type].map((color, j) =>
        id === 0 || type === 'gem' || type === 'cache' ? color : mix(color, (type === 'clay' ? biome.earth : biome.stone)[j], .72));
      material(a, type, palette, seed, biome);
      a.restore();
      continue;
    }
    const soft = type === 'soft';
    const palette = soft ? biome.earth : biome.stone;
    const stone = type === 'chain' ? palette.map(c => mix(c, biome.cave, .22)) : palette;
    grains(a, stone, seed, soft, biome.feature);
    if (type === 'ore') deposit(a, biome.ore, seed, biome.feature, false);
    if (type === 'rare') deposit(a, ['#ffe3ff','#e88bff','#ab5eda','#5f3d8d'], seed, 'geode', true);
    if (type === 'chain') chain(a, stone, biome.chain, seed);
    if (type === 'repair') {
      rect(a, '#153f36', 6, 6, 20, 20);
      rect(a, '#58bd86', 7, 7, 18, 18);
      rect(a, '#184f46', 9, 9, 14, 14);
      rect(a, '#dcffe1', 14, 10, 4, 12);
      rect(a, '#dcffe1', 10, 14, 12, 4);
    }
    if (type === 'checkpoint') {
      relic(a, 'gate', '#75d9ff', false);
    }
    if (i >= typeIndex.gate && i < typeIndex.repair) {
      const tint = type.startsWith('node') ? '#7ddcde' : type.startsWith('core') ? '#ff8b5a' : biome.ore[1];
      const locked = type.endsWith('Locked');
      relic(a, type, locked ? mix(tint, biome.cave, .55) : tint, locked);
    }
    if (i >= types.length) cap(a, biome.cap, biome.earth, seed, biome.feature);
    a.restore();
  }
  const air = makeCanvas(WORLD, 160), wall = makeCanvas(WORLD, CAVE_HEIGHT), hero = makeCanvas(WORLD, 139);
  surface(air.getContext('2d'), biome, id, false);
  cave(wall.getContext('2d'), biome, id);
  const h = hero.getContext('2d');
  surface(h, biome, id, true);
  for (let row = 0; row < 2; row++) for (let col = 0; col < COLS; col++) {
    const variant = hash(row * 319 + col * 91 + 7) % VARIANTS;
    h.drawImage(atlas, variant * TILE, (row ? (col % 3 ? 2 : 1) : types.length) * TILE, TILE, TILE, col * TILE, 106 + row * TILE, TILE, TILE);
  }
  const glow = makeCanvas(128, 128), g = glow.getContext('2d');
  const light = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  light.addColorStop(0, biome.ore[1] + '62');
  light.addColorStop(.55, biome.ore[1] + '24');
  light.addColorStop(1, biome.ore[1] + '00');
  rect(g, light, 0, 0, 128, 128);
  return textureBank[id] = { atlas, air, wall, hero, glow };
}

const axes = new Map();
function axeSprite(color, makeCanvas) {
  if (axes.has(color)) return axes.get(color);
  const img = makeCanvas(32, 32), a = img.getContext('2d');
  const rows = [
    '..........oooooooo............',
    '.........ohhhhhhhhooo.........',
    '......ooohbbbmmmmmhhoo........',
    '.....ohhhbbmmmmmmmmmmhhoo.....',
    '.....ohhbmmdddmmmdmmmmmhho....',
    '...oohbmmdddoowoomddmmmmho....',
    '...ohbmmddooowWwwoooddmmhhoo..',
    '..ohbmddooo..owwo...oodmmhho..',
    '..ohbdoo.....owWo.....oodmhho.',
    '.ohbdo.......owWo.......odmho.',
    '.ohdo........owWo........omho.',
    'ohdo.........owWo.........odo.',
    'ooo..........owWo..........oo.',
    '.............owWo.............',
    '.............owWo.............',
    '.............owWo.............',
    '.............owLo.............',
    '.............oWwo.............',
    '.............owWo.............',
    '.............owWo.............',
    '.............owLo.............',
    '.............owWo.............',
    '.............oWwo.............',
    '.............oLLo.............',
    '.............oWWo.............',
    '.............oLLo.............',
    '.............owWo.............',
    '.............oooo.............'
  ];
  pixels(a, { o:'#1c1921', h:mix(color,'#fff4d5',.69), b:mix(color,'#fff4e3',.37), m:color, d:mix(color,'#31202a',.45), w:'#d2985c', W:'#8d5739', L:'#493036' }, 1, 2, rows);
  axes.set(color, img);
  return img;
}
const cracks = [
  [13,0,13,4,16,7,15,10,20,13,20,17,25,20,25,25,29,30],
  [1,21,5,21,8,17,11,16,11,12,15,10,20,8,24,8,27,3,31,2],
  [5,4,10,7,11,12,16,15,16,20,12,24,12,27,8,31],
  [0,12,4,13,7,11,11,12,16,15,20,14,25,14,29,12,31,12]
];
let crackAtlas;
function cacheCracks(makeCanvas) {
  if (crackAtlas) return crackAtlas;
  const img = makeCanvas(TILE * 4, TILE * 2), c = img.getContext('2d');
  for (let stage = 0; stage < 4; stage++) for (let mirror = 0; mirror < 2; mirror++) {
    c.save();
    c.beginPath();
    c.rect(stage * TILE, mirror * TILE, TILE, TILE);
    c.clip();
    c.translate((stage + mirror) * TILE, mirror * TILE);
    if (mirror) c.scale(-1, 1);
    for (let j = 0; j <= stage; j++) {
      const path = j === 0 && stage === 0 ? cracks[j].slice(0, 10) : cracks[j];
      stroke(c, '#ffead188', path.map((p,i) => i % 2 ? p + (stage >= 2 ? 2 : 1) : p));
      stroke(c, '#190f18ed', path, stage >= 2 ? 2 : 1);
    }
    c.restore();
  }
  return crackAtlas = img;
}
function damageOverlay(c, img, x, y, hp, mirror) {
  const stage = +(hp < .67) + +(hp < .42) + +(hp < .18);
  c.drawImage(img, stage * TILE, mirror * TILE, TILE, TILE, x, y, TILE, TILE);
  rect(c, '#18161a', x + 6, y + 26, 20, 4);
  rect(c, '#f3bd71', x + 7, y + 27, Math.max(1, Math.round(hp * 18)), 2);
}
function mark(c, x, y) {
  for (const i of [0, 1]) for (const j of [0, 1]) {
    rect(c, '#231922', x + (i ? 20 : 1), y + (j ? 28 : 1), 11, 3);
    rect(c, '#231922', x + (i ? 28 : 1), y + (j ? 20 : 1), 3, 11);
    rect(c, '#fff0b0', x + (i ? 21 : 2), y + (j ? 29 : 2), 9);
    rect(c, '#fff0b0', x + (i ? 29 : 2), y + (j ? 21 : 2), 1, 9);
  }
}
function drawAxe(c, img, x, y, size, angle) {
  c.save();
  c.translate(Math.round(x), Math.round(y));
  c.rotate(angle);
  c.drawImage(img, -size / 2, -size * 8 / 32, size, size);
  c.restore();
}
function zoneIndex(zone) {
  if (typeof zone === 'number') return Number.isInteger(zone) && BIOMES[zone] ? zone : 0;
  const i = ZONES.findIndex(z => z === zone || z.name?.[1] === zone?.name?.[1]);
  return Math.max(0, i);
}

exports.createRenderer = function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  const makeCanvas = (width, height) => {
    const img = (canvas.ownerDocument || document).createElement('canvas');
    img.width = width;
    img.height = height;
    return img;
  };
  const frame = makeCanvas(WORLD, 224), c = frame.getContext('2d');
  let view, camera = 0, lastRun, lastTime = 0;
  const particles = [], flashes = [], trail = [];

  function draw(run, zone = ZONES[0], material = MATERIALS[0], options = {}) {
    const bounds = canvas.getBoundingClientRect(), width = bounds.width, height = bounds.height;
    if (!width || !height) { view = null; return; }
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    const bw = Math.max(1, Math.round(width * dpr)), bh = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;
    ctx.imageSmoothingEnabled = false;
    const id = zoneIndex(zone), biome = BIOMES[id], gfx = cacheBiome(id, makeCanvas);
    material = (typeof material === 'number' ? MATERIALS[material] : material) || MATERIALS[0];
    const axe = axeSprite(material.color, makeCanvas);
    const now = performance.now() / 1000, dt = clamp(now - lastTime, 0, .05);
    lastTime = now;
    if (!run) {
      view = null;
      if (lastRun) particles.length = flashes.length = trail.length = 0;
      lastRun = null;
      drawPreview(gfx, biome, axe, bw, bh, options.reduced ? 0 : now);
      return;
    }
    const scale = Math.min(width / COLS, height / 7);
    const visible = height / scale, left = (width - COLS * scale) / 2;
    const rows = run.rows || ZONES[id].rows;
    const goal = clamp(run.y - visible * .39, -2.75, Math.max(-2.75, rows + .4 - visible));
    if (run !== lastRun) { camera = goal; trail.length = 0; }
    else camera += (goal - camera) * (1 - Math.exp(-dt * 10));
    lastRun = run;
    const top = Math.round(camera * TILE), fh = Math.ceil(visible * TILE);
    if (frame.height !== fh) frame.height = fh;
    c.imageSmoothingEnabled = false;
    view = { left, scale, camera: top / TILE };
    rect(c, biome.cave, 0, 0, WORLD, fh);
    for (let y = Math.max(0, Math.floor(top / CAVE_HEIGHT) * CAVE_HEIGHT); y < top + fh; y += CAVE_HEIGHT) {
      c.drawImage(gfx.wall, 0, y - top);
    }
    if (top < 0) c.drawImage(gfx.air, 0, -top - gfx.air.height);
    const ax = Math.round(run.x * TILE), ay = Math.round(run.y * TILE) - top;
    if (top + fh > 0) {
      c.save();
      c.beginPath();
      c.rect(0, Math.max(0, -top), WORLD, fh);
      c.clip();
      c.drawImage(gfx.glow, ax - 75, ay - 75, 150, 150);
      c.restore();
    }
    const blocks = run.grid || run.blocks, start = run.grid ? Math.max(0, Math.floor(top / TILE)) * COLS : 0;
    const end = run.grid ? Math.min(blocks.length, Math.ceil((top + fh) / TILE) * COLS) : blocks.length;
    const target = run.target?.id ?? run.target;
    for (let i = start; i < end; i++) {
      const b = blocks[i];
      if (!b || b.dead) continue;
      const y = Math.round((b.y - .5) * TILE) - top;
      if (y + TILE <= 0 || y >= fh) continue;
      const x = Math.round((b.x - .5) * TILE), variant = hash(x * 127 + (y + top) * 907 + 63) % VARIANTS;
      let type = Object.hasOwn(typeIndex, b.type) ? b.type : (b.art || b.type);
      if ((type === 'node' && run.shellOpen === false) || (type === 'core' && run.nodes != null && run.nodes < 3)) type += 'Locked';
      const tex = typeIndex[type] ?? typeIndex.soft;
      const sy = y + top === 0 ? (cappedIndex[type] ?? tex) : tex;
      c.drawImage(gfx.atlas, variant * TILE, sy * TILE, TILE, TILE, x, y, TILE, TILE);
      if (/^(ore|gem|rare)$/.test(type)) {
        const phase = options.reduced ? 1 : Math.pow(Math.max(0, Math.sin(now * (type === 'ore' ? 2 : 3.2) + x * .87 + (y + top) * .19)), 7);
        c.globalAlpha = .17 + phase * .62;
        rect(c, type === 'ore' ? biome.ore[0] : '#ffeaff', x + 14 + variant, y + 13, 2);
        if (type !== 'ore') rect(c, '#ffeaff', x + 14 + variant, y + 12, 1, 3);
        c.globalAlpha = 1;
      }
      if (b.hp < b.max && b.max > 0) damageOverlay(c, cacheCracks(makeCanvas), x, y, clamp(b.hp / b.max, 0, 1), variant % 2);
      if (b.id === target) mark(c, x, y);
    }
    c.globalCompositeOperation = 'screen';
    c.globalAlpha = .38;
    c.drawImage(gfx.glow, ax - 59, ay - 59, 118, 118);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    if (!options.reduced) {
      const strength = clamp((Math.hypot(run.vx || 0, run.vy || 0) - 2) / 8, 0, 1);
      const previous = trail[trail.length - 1];
      if (strength && (!previous || Math.hypot(previous.x - ax, previous.y - ay - top) > 3)) {
        trail.push({ x: ax, y: ay + top, born: now, life: .07 + strength * .14, strength });
      }
      while (trail.length > 10) trail.shift();
      for (let i = trail.length - 1; i >= 0; i--) {
        const t = trail[i], a = 1 - (now - t.born) / t.life;
        if (a <= 0) { trail.splice(i, 1); continue; }
        const size = Math.max(1, Math.round(a * (1 + t.strength * 3)));
        c.globalAlpha = a * t.strength * .62;
        rect(c, biome.ore[0], t.x - 1, t.y - top - 1, size, size);
      }
      c.globalAlpha = 1;
    } else trail.length = 0;
    drawEffects(now, top, options.reduced);
    drawAxe(c, axe, ax, ay, 27, run.angle || 0);
    const destX = Math.round(left * bw / width), destW = bw - 2 * destX;
    if (destX > 0) rect(ctx, '#19151d', 0, 0, bw, bh);
    ctx.drawImage(frame, 0, 0, WORLD, visible * TILE, destX, 0, destW, bh);
    view.left = destX * width / bw;
    view.scaleX = destW * width / bw / COLS;
  }

  function drawPreview(gfx, biome, axe, width, height, time) {
    const h = gfx.hero.height;
    if (frame.height !== h) frame.height = h;
    c.imageSmoothingEnabled = false;
    c.drawImage(gfx.hero, 0, 0);
    c.drawImage(gfx.glow, 80, 2, 128, 128);
    const y = 53 + Math.round(Math.sin(time * 1.65) * 3), angle = .62 + Math.sin(time * .92) * .045;
    drawAxe(c, axe, 147, y, 78, angle);
    for (let i = 0; i < 11; i++) {
      const phase = i * 2.4 + time * .24, x = 144 + Math.round(Math.cos(phase) * (23 + i * 2)), py = y + Math.round(Math.sin(phase) * (18 + i));
      rect(c, i % 2 ? '#fff1be' : biome.ore[0], x, py, i % 4 ? 1 : 3);
      if (i % 4 === 0) rect(c, '#fff5cf', x + 1, py - 1, 1, 3);
    }
    const zoom = Math.max(width / WORLD, height / h), w = width / zoom, cropH = height / zoom;
    ctx.drawImage(frame, (WORLD - w) / 2, (h - cropH) * .51, w, cropH, 0, 0, width, height);
  }

  function drawEffects(now, top, reduced) {
    for (let i = flashes.length - 1; i >= 0; i--) {
      const f = flashes[i], u = (now - f.born) / f.life;
      if (u >= 1) { flashes.splice(i, 1); continue; }
      const x = Math.round(f.x * TILE), y = Math.round(f.y * TILE) - top;
      c.globalAlpha = (1 - u) * (reduced ? .55 : .8);
      if (f.type === 'chain') {
        const tx = Math.round(f.toX * TILE), ty = Math.round(f.toY * TILE) - top;
        if (!reduced) stroke(c, f.color, [x, y, (x + tx) / 2 + 3, (y + ty) / 2 - 3, tx, ty]);
        rect(c, f.color, tx - 2, ty - 2, 4, 4);
        continue;
      }
      if (f.label) {
        const ly = y - (reduced ? 11 : 11 + Math.round(u * 9));
        c.font = 'bold 9px monospace';
        c.textAlign = 'center';
        c.strokeStyle = '#211824';
        c.lineWidth = 2;
        const lx = clamp(x, 31, WORLD - 31);
        c.strokeText(f.label, lx, ly);
        c.fillStyle = f.color;
        c.fillText(f.label, lx, ly);
      }
      const d = reduced ? 8 : Math.round(3 + u * f.spread);
      for (const dx of [-d, d]) for (const dy of [-d, d]) {
        rect(c, f.color, x + dx, y + dy, 3);
        rect(c, f.color, x + dx + 1, y + dy - 1, 1, 3);
      }
    }
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i], age = now - p.born;
      if (age >= p.life) { particles.splice(i, 1); continue; }
      if (reduced) continue;
      const x = Math.round((p.x + p.vx * age) * TILE), y = Math.round((p.y + p.vy * age + 4 * age * age) * TILE) - top;
      c.globalAlpha = 1 - age / p.life;
      rect(c, p.color, x, y, p.size, p.size);
      if (p.coin) rect(c, '#a96b25', x + 1, y + 1);
      else if (p.size > 2) rect(c, '#fff2cd', x, y, p.size - 1);
    }
    c.globalAlpha = 1;
  }

  function effects(events, options = {}) {
    const now = performance.now() / 1000;
    for (const e of events || []) {
      const x = e.x ?? e.block?.x, y = e.y ?? e.block?.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const type = String(e.kind ?? e.type ?? '').toLowerCase();
      if (!/^(hit|effect|break|shard|gate|shell|win|repair|checkpoint|chain)$/.test(type)) continue;
      const biome = BIOMES[zoneIndex(e.zone ?? lastRun?.zone)];
      if (type === 'chain') {
        if (Number.isFinite(e.toX) && Number.isFinite(e.toY)) {
          flashes.push({ x, y, type, toX: e.toX, toY: e.toY, color: biome.chain, born: now, life: .23 });
        }
        continue;
      }
      const cache = type === 'break' && e.blockType === 'cache';
      const strong = /^(break|gate|shell|win|shard|repair|checkpoint)$/.test(type);
      const color = cache ? '#ffd95b' : type === 'repair' ? '#85f9a5' : type === 'checkpoint' ? '#87e7ff' :
        /^(effect|shard)$/.test(type) ? biome.chain : strong ? biome.ore[0] : '#ffe6b4';
      const debris = e.art === 'soft' ? biome.earth : e.art === 'ore' ? biome.ore : e.art === 'chain' ? [biome.chain] : biome.stone;
      const label = cache ? `+${e.value}` : type === 'repair' ? '+' : type === 'checkpoint' ? '◆' :
        type === 'break' && e.combo >= 3 && e.combo % 3 === 0 ? `×${e.combo}` : '';
      flashes.push({ x, y, color, label, born: now, life: label ? .57 : strong ? .32 : .15, spread: strong ? 14 : 8 });
      if (!options.reduced) for (let i = 0; i < (strong ? 9 : 3); i++) {
        const a = Math.random() * TAU, speed = .55 + Math.random() * (strong ? 3 : 1.6);
        particles.push({ x, y, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed - (cache ? 1.8 : .9),
          born: now, life: .19 + Math.random() * .32, size: cache ? 3 : 1 + Math.floor(Math.random() * (strong ? 3 : 2)),
          coin: cache, color: cache || type === 'repair' || type === 'checkpoint' || i % 3 === 0 ? color : debris[i % debris.length] });
      }
    }
    if (particles.length > 150) particles.splice(0, particles.length - 150);
    if (flashes.length > 24) flashes.splice(0, flashes.length - 24);
  }

  function pick(event, run) {
    const miss = { pickaxe: false, id: null };
    if (!run || !view || run !== lastRun) return miss;
    const bounds = canvas.getBoundingClientRect(), px = event.clientX - bounds.left, py = event.clientY - bounds.top;
    if (px < 0 || px >= bounds.width || py < 0 || py >= bounds.height) return miss;
    const x = (px - view.left) / view.scaleX, y = py / view.scale + view.camera;
    if (x < 0 || x >= COLS || y < 0) return miss;
    const b = run.grid ? run.grid[Math.floor(y) * COLS + Math.floor(x)] : run.blocks.find(b => x >= b.x - .5 && x < b.x + .5 && y >= b.y - .5 && y < b.y + .5);
    return b && !b.dead ? { pickaxe: false, id: b.id } : miss;
  }

  return { draw, pick, effects };
};

},
"./foreman-lines.cjs": function(module,exports,require){
module.exports = {
  intro: [
    ['Заходи. Кирка на верстаке, шахта под ногами.', 'Come in. Pick on the bench, mine underfoot.'],
    ['Я за верстаком. Ты за проходку.', 'I mind the bench. You mind the shaft.'],
    ['Начнём с дерева. Не смейся, оно уже приносило деньги.', 'We start with wood. Don’t laugh; it’s paid before.'],
    ['Первый спуск — знакомство, не экзамен.', 'The first descent is an introduction, not an exam.'],
    ['Лампа горит. Значит, смена началась.', 'Lamp’s on. That means we’re on shift.'],
    ['Дай кирке упасть. Дальше познакомишься с отскоком.', 'Let the pick fall. Then you’ll meet the bounce.'],
    ['Сначала глянь, куда она отскакивает.', 'First, watch where it bounces.'],
    ['На верстаке пусто? Ничего, шахта полная.', 'Bench look empty? The mine’s full.'],
  ],
  general: [
    ['Кирка не читает планы. Камень тем более.', 'The pick can’t read plans. Neither can the rock.'],
    ['Мел на пальцах, руда на весах. Хорошая смена.', 'Chalk on the fingers, ore on the scale. Good shift.'],
    ['В шахте даже тишина в пыли.', 'Down here, even the silence gets dusty.'],
    ['Отскок тоже часть удара. Смотри, куда он ведёт.', 'The bounce is part of the hit. Watch where it leads.'],
    ['Поставь метку там, куда хочешь направить кирку.', 'Mark the block you want to steer toward.'],
    ['На соседний столбец иной раз проще уйти боком.', 'Sometimes a sideways move is the easiest way into the next column.'],
    ['Глубина глубиной, а добыча тоже дело.', 'Depth matters. So does coming back with a haul.'],
    ['Если бьёшься об одно и то же, смени цель.', 'If you keep hitting the same thing, pick a new target.'],
    ['Проверь кирку перед спуском, не после.', 'Check your pick before the descent, not after.'],
    ['Пыль осядет. Вот тогда и посмотрим, что вышло.', 'Let the dust settle. Then we’ll see what we got.'],
    ['На карте ровные клетки. Внизу всё с характером.', 'The map has neat squares. Down there, each one has a temper.'],
    ['Мой чай холодный. Стало быть, ты давно под землёй.', 'My tea’s cold. You must’ve been down there a while.'],
  ],
  lore0: [
    ['В почве ещё попадаются корни. Деревья не знают, где кончаться.', 'There are still roots in the soil. Trees don’t know where to stop.'],
    ['Эту землю я и на сапогах узнаю.', 'I’d know this soil by the mud on my boots.'],
    ['Здесь глина налипает даже на мел.', 'Around here, clay sticks to the chalk, too.'],
    ['Сверху это поле. Снизу — потолок.', 'From above it’s a field. From below it’s a ceiling.'],
    ['Первую пробу отсюда я принёс в кармане.', 'I carried the first sample out of here in my pocket.'],
    ['Кому ком земли, а кому начало карты.', 'To some it’s a clod. To me it’s the start of a map.'],
    ['В почве удобно учиться вести кирку.', 'Topsoil’s a good place to learn how to guide the pick.'],
    ['Свет у входа — дневной. Здесь это ещё заметно.', 'The light at the entrance is daylight. You can still tell here.'],
  ],
  lore1: [
    ['Белая пыль? Добро пожаловать в известняк.', 'White dust? Welcome to Limestone.'],
    ['Известняк оставляет подпись на рукавах.', 'Limestone signs its name on your sleeves.'],
    ['На светлом камне видна каждая старая царапина.', 'Pale rock shows every old scratch.'],
    ['Здесь я перестал чертить белым мелом.', 'This is where I stopped using white chalk.'],
    ['Крошащийся блок может задеть соседей.', 'A crumbling block can damage its neighbors.'],
    ['Сухой скол известняка звучит как чашка о блюдце.', 'A dry limestone chip sounds like a cup on a saucer.'],
    ['В складках известняка порой угадываются ракушки.', 'Sometimes you can make out shells in the folds of limestone.'],
    ['Смахни пыль с карты: это не новая штольня.', 'Brush the dust off the map. That’s not a new tunnel.'],
  ],
  lore2: [
    ['Ржавый цвет на срезе выдаёт железный пласт.', 'That rusty color on the face gives away an iron seam.'],
    ['У железного забоя свой звон. Мне он и в мастерской слышится.', 'An iron face has its own ring. I hear it even in the workshop.'],
    ['По жиле проще следить, где ты уже прошёл.', 'A seam makes it easier to see where you’ve been.'],
    ['В этом пласте закладкой служит ржавая пыль.', 'Rust-colored dust makes a fine bookmark in this seam.'],
    ['Хороший скол отсюда так и просится на наковальню.', 'A good chip from here looks right at home on the anvil.'],
    ['Железо звенит. Не значит, что оно сдаётся.', 'Iron rings. Doesn’t mean it’s giving in.'],
    ['На моей схеме железные пласты отмечены красным.', 'I mark the Iron Seams in red on my map.'],
    ['Не путай цвет руды с цветом рукояти. Тут обе рыжие.', 'Don’t mix up the ore and the handle. Both turn rusty red here.'],
  ],
  lore3: [
    ['Золотая жила видна издалека. Добраться — другое дело.', 'You can see a gold vein from afar. Reaching it is another matter.'],
    ['Здесь и пустая порода носит золотую окантовку.', 'Even the waste rock wears gold trim here.'],
    ['Золото красиво на весах, не только при лампе.', 'Gold looks good on the scale, not just by lamplight.'],
    ['В жёлтых прожилках лампа отражается, будто в старой монете.', 'Lamplight on those yellow streaks looks like light on an old coin.'],
    ['Золотой блеск на стене не делает стену проходом.', 'A glint of gold doesn’t turn a wall into a passage.'],
    ['Ради одной вспышки не забывай, куда шёл.', 'Don’t let one glint make you forget where you were headed.'],
    ['На карте жилы тонкие. В забое в них помещается вся смена.', 'The veins look thin on a map. At the face, one can take a whole shift.'],
    ['Прибереги восторг до взвешивания.', 'Save the cheering for the weigh-in.'],
  ],
  lore4: [
    ['В алмазных пещерах свет дробится о грани.', 'In the Diamond Caverns, light breaks across the facets.'],
    ['Лампа одна, а бликов целая бригада.', 'One lamp, a whole crew of reflections.'],
    ['Алмазный блеск не обещает лёгкого скола.', 'Diamond sparkle doesn’t promise an easy chip.'],
    ['Синий отблеск на карте — от камня, не от чернил.', 'That blue gleam on the map is rock, not ink.'],
    ['У алмазной грани и пыль кажется нарядной.', 'Even dust looks dressed up next to a diamond facet.'],
    ['В этой пещере свои огни. Лампу всё равно не убирай.', 'This cavern has lights of its own. Keep your lamp anyway.'],
    ['Я однажды принял блик за отметку. Теперь метки проверяю.', 'I mistook a glint for a mark once. Now I check twice.'],
    ['Красивый образец. Ещё красивее, когда он уже на весах.', 'Pretty sample. Prettier when it’s on the scale.'],
  ],
  lore5: [
    ['В разломе у каждого скола свой голос.', 'In the Rift, every chip has its own voice.'],
    ['Кристаллы здесь будто выросли поперёк чертежа.', 'The crystals here look like they grew across the blueprint.'],
    ['По фиолетовым граням лампа гуляет без нас.', 'Lamplight wanders those violet facets without us.'],
    ['Здесь эхо не похоже на звук, который ты издал.', 'Here the echo sounds nothing like the noise you made.'],
    ['На плане разлом — линия. Вблизи это целая стена граней.', 'On the map the Rift is a line. Up close it’s a wall of facets.'],
    ['Соседние кристаллы будто подхватывают звон друг друга.', 'Neighboring crystals sound like they pick up each other’s ring.'],
    ['В разломе лучше следить за меткой, чем за отблеском.', 'In the Rift, trust your mark over a reflection.'],
    ['Кристалл на верстаке молчит. Здесь слушать интереснее.', 'A crystal on the bench stays quiet. More to hear down here.'],
  ],
  lore6: [
    ['Оболочка и узлы — это ещё не само ядро.', 'The shell and nodes aren’t the Core itself.'],
    ['У дна смотри не только на глубину, но и на препятствия.', 'Near the bottom, watch the obstacles as well as the depth.'],
    ['Красный отсвет тут ложится даже на оборот карты.', 'The red glow gets onto the back of the map down here.'],
    ['Жар на бумаге не нарисуешь. А жаль.', 'You can’t draw heat on paper. Shame, that.'],
    ['Здесь камень краснее, чем угли в горне.', 'The rock here is redder than the forge coals.'],
    ['Помечай узлы отдельно. Они не просто часть фона.', 'Mark the nodes separately. They’re not just scenery.'],
    ['Оставь на карте место для оболочки. Она здесь главное, что бросается в глаза.', 'Leave room for the shell on the map. It’s the first thing you’ll notice.'],
    ['У самого ядра аккуратная метка дороже догадки.', 'At the Core, a clear mark is worth more than a guess.'],
  ],
  upgrade0: [
    ['Теперь каждый удар снимет больше прочности с блока.', 'Each hit takes more out of a block now.'],
    ['Добавили удару веса, а не шума.', 'We gave the hit more weight, not more noise.'],
    ['Крепкий блок — повод усилить удар.', 'A stubborn block is a good reason to boost damage.'],
    ['Урон пригодится там, где кирка долго долбит одну точку.', 'Damage helps when the pick keeps hammering the same spot.'],
    ['Проверим новый удар на старом упрямце.', 'Let’s test the new hit on an old holdout.'],
    ['Не обещаю расколоть всё с ходу. Но удар будет весомее.', 'I won’t promise a clean break on the first hit. It’ll hit harder, though.'],
    ['Тот же замах, больше работы по камню.', 'Same swing, more work done on the rock.'],
    ['Хватит щекотать забой. Добавили урон.', 'Enough tickling the rock face. Damage is up.'],
  ],
  upgrade1: [
    ['Кирка теперь выдержит больше износа.', 'The pick can stand more wear now.'],
    ['Подкрепили кирку. Пусть тоже держит смену.', 'We reinforced the pick. Let it put in a full shift, too.'],
    ['Прочность — запас на лишние встречи с камнем.', 'Durability is room for a few more encounters with rock.'],
    ['Крепче насадили. Вот и весь фокус.', 'Fitted it tighter. That’s the whole trick.'],
    ['Теперь износ не так скоро отправит тебя наверх.', 'Wear won’t send you back up quite so soon.'],
    ['Не бессмертная, зато выносливее.', 'Not immortal. Just tougher.'],
    ['Кирке полезен запас прочности, как мне запас чая.', 'The pick needs spare durability like I need spare tea.'],
    ['На долгий спуск крепкая кирка не помешает.', 'A sturdy pick comes in handy on a long descent.'],
  ],
  upgrade2: [
    ['Подтянули рикошет: отскок живее.', 'Ricochet tuned. The bounce has more life now.'],
    ['Следи за дугой: кирка отскакивает выше.', 'Watch the arc: the pick bounces higher now.'],
    ['Скорость отскока прибавили. Привыкни к новому ритму.', 'Bounce speed is up. Get a feel for the new rhythm.'],
    ['Теперь после удара у кирки больше ходу.', 'The pick carries more speed out of an impact now.'],
    ['Круче дуга — раньше думай о следующей цели.', 'With a livelier arc, think about the next target sooner.'],
    ['Это настройка отскока, не заточка.', 'That was a bounce tune-up, not a sharpening.'],
    ['Первый рикошет после настройки лучше просто проследить.', 'After a tune-up, just watch the first bounce.'],
    ['У кирки теперь свой новый ритм. Подлови его.', 'The pick’s got a new rhythm. Find it.'],
  ],
  upgrade3: [
    ['Теперь часть удара сильнее достаётся соседним блокам.', 'More impact damage reaches neighboring blocks now.'],
    ['Целься в середину скопления: соседям тоже достанется.', 'Aim into the middle of a cluster. The neighbors get a share.'],
    ['Один прямой удар, а работы по соседям больше.', 'One direct hit, more work done on the blocks around it.'],
    ['По одиночному блоку область удара не оценишь.', 'A lone block won’t show you what splash is worth.'],
    ['Удар по краю и удар в гуще теперь ощущаются по-разному.', 'An edge hit and a hit in the thick of it feel different now.'],
    ['Не всё, что треснет, кирка заденет остриём.', 'Not everything that cracks has to meet the point.'],
    ['В плотной породе область удара не простаивает.', 'In packed rock, splash doesn’t sit idle.'],
    ['Бей туда, где соседям некуда деваться.', 'Hit where the neighbors are packed in tight.'],
  ],
  upgrade4: [
    ['За добычу теперь платят больше.', 'The same haul pays better now.'],
    ['Кирка та же, расценки лучше.', 'Same pick, better rates.'],
    ['Сделку поправили в нашу пользу.', 'We got a better deal for our side.'],
    ['Доход помогает оплатить следующую заточку.', 'Better income helps pay for the next sharpening.'],
    ['На забое этой прибавки не услышишь. На расчёте заметишь.', 'You won’t hear this upgrade at the rock face. You’ll notice at payday.'],
    ['Мелочь на каждой выплате. В книге уже не мелочь.', 'A little extra on each payout adds up in the ledger.'],
    ['Смотри на кассу, не на трещины: улучшили доход.', 'Watch the till, not the cracks. We upgraded income.'],
    ['Отныне та же работа лучше кормит мастерскую.', 'The same work keeps the workshop better fed now.'],
  ],
  upgrade5: [
    ['Пассивные эффекты теперь бьют сильнее.', 'Passive effects hit harder now.'],
    ['Усилили то, что срабатывает само.', 'We boosted the effects that fire on their own.'],
    ['Не ищи новую кнопку. Это усиление пассивок.', 'Don’t look for a new button. This boosts passives.'],
    ['Когда пассивка сработает, от неё будет больше толку.', 'When a passive triggers, it’ll do more for you.'],
    ['Автоэффекты получили прибавку к силе, а не новый распорядок.', 'Auto effects got more power, not a new schedule.'],
    ['Основной удар не трогали. Настроили подмогу.', 'We left the main hit alone and tuned the backup.'],
    ['Кирка работает, пассивки подхватывают. Теперь с большей силой.', 'The pick works, the passives pitch in. Now they pitch in harder.'],
    ['Проверь, какие пассивки у тебя включены.', 'Check which passives you have equipped.'],
  ],
  upgrade6: [
    ['Теперь проще поправить направление рикошета.', 'You can steer your ricochet more sharply now.'],
    ['Метка та же, а поправка к отскоку сильнее.', 'Same mark, stronger correction on the bounce.'],
    ['Контроль полезен, когда отскок уводит от цели.', 'Control helps when the bounce pulls away from your target.'],
    ['Целься заранее: рикошет заметнее свернёт к метке.', 'Mark your target early. The bounce can turn toward it more now.'],
    ['Это прибавка к повороту, не к силе удара.', 'That’s a boost to steering, not to damage.'],
    ['Теперь проще поправить неудачный угол.', 'A bad angle is easier to correct now.'],
    ['Попробуй новую настройку на метке сбоку.', 'Try the new tuning with a mark off to one side.'],
    ['Если цель сменилась, смени и метку. Кирка догадки не читает.', 'New target, new mark. The pick can’t read minds.'],
  ],
  upgrade7: [
    ['Влево и вправо кирка теперь ходит быстрее.', 'The pick moves left and right faster now.'],
    ['Боковой ход подтянули. Удерживай направление с оглядкой.', 'Lateral speed is up. Mind how long you hold a direction.'],
    ['До соседнего столбца теперь доберёшься быстрее.', 'You’ll reach the next column faster now.'],
    ['Это прибавка вбок, не вниз.', 'That’s a speed boost sideways, not downward.'],
    ['Проверь новый боковой ход на короткой перебежке.', 'Try the new lateral speed on a short crossing.'],
    ['Держи направление чуть меньше, если проскакиваешь мимо.', 'If you overshoot, hold the direction a little less.'],
    ['Кирка быстрее пересечёт забой по твоей команде.', 'On your steer, the pick crosses the face faster.'],
    ['Для смены столбца теперь нужно меньше времени.', 'It takes less time to change columns now.'],
  ],
  material: [
    ['Новый материал — новый запас прочности и урона.', 'A new material brings more durability and damage.'],
    ['Проверь, какая кирка выбрана, прежде чем спускаться.', 'Check which pick is selected before you descend.'],
    ['Улучшения работают от основы. Материал — и есть основа.', 'Upgrades build on the base. Material is that base.'],
    ['Записал материал в журнал. Теперь покажи его камню.', 'Material’s in the log. Now show it to the rock.'],
    ['На верстаке обновка. Жаль, блеск держится до первого удара.', 'New gear on the bench. Shame the shine only lasts until the first hit.'],
    ['Хорошая основа пригодится и без украшений.', 'A sound base is useful without any trimmings.'],
    ['Новую кирку узнаешь не по цвету, а по первому удару.', 'You’ll know the new pick by its first hit, not its color.'],
    ['Сменили материал, не работу: камень всё ещё ждёт.', 'The material changed, not the job. The rock is still waiting.'],
  ],
  effect: [
    ['Активный эффект оставь на подходящий момент.', 'Save your active effect for the right moment.'],
    ['Пассивку нажимать не надо. У неё свои условия.', 'No need to press anything for a passive. It has its own trigger.'],
    ['Ударная волна пригодится среди целых блоков.', 'Shockwave comes in handy amid intact blocks.'],
    ['Резкий разворот ведёт к метке, а без метки — вниз.', 'Sharp Turn steers toward your mark, or down without one.'],
    ['Дрону можно подсказать цель меткой.', 'Give the drone a target by marking it.'],
    ['Резонанс ждёт следующего удара.', 'Resonance waits for your next hit.'],
    ['Цепная молния помогает достать не одну цель.', 'Chain Lightning can reach more than one target.'],
    ['Бур помогает бить по блоку снизу.', 'The Drill helps hit the block below.'],
  ],
  weak: [
    ['Долго грызёшь один блок? Проверь урон.', 'Still chewing on one block? Check your damage.'],
    ['Если кирка изнашивается раньше времени, добавь прочности.', 'If the pick wears out too soon, invest in durability.'],
    ['Не идёт глубина — собери добычу на улучшение.', 'Not gaining depth? Bring up a haul for an upgrade.'],
    ['Слабый удар не исправишь одним терпением.', 'Patience alone won’t fix a weak hit.'],
    ['Ремонтный блок может дать кирке ещё поработать.', 'A repair block can keep the pick working a bit longer.'],
    ['Упёрся в крепкий блок? Попробуй другую цель.', 'Stuck on a tough block? Try a different target.'],
    ['Малый спуск — не пустой, если есть что взвесить.', 'A short descent isn’t wasted if there’s something to weigh.'],
    ['Посмотри, что кончается раньше: запас прочности или терпение.', 'See which runs out first: durability or patience.'],
  ],
  haul: [
    ['На весы, пожалуйста. Пыль можешь оставить себе.', 'On the scale, please. You can keep the dust.'],
    ['Добыча в мастерской. Можно считать.', 'Haul’s in the workshop. Time to count it.'],
    ['В книге прибавилось. В забое убавилось.', 'More in the ledger. Less in the rock face.'],
    ['Весы скрипнули. Вот это разговор.', 'The scale creaked. Now we’re talking.'],
    ['Что подняли, то и пустим в дело.', 'What we brought up, we’ll put to work.'],
    ['На стол с добычей. Кружку я уже убрал.', 'Haul goes on the table. I’ve moved my mug.'],
    ['Пыль стряхни, остальное положи на весы.', 'Shake off the dust and put the rest on the scale.'],
    ['Теперь решай, что этой добычей улучшить.', 'Now decide what to upgrade with that haul.'],
  ],
  checkpoint: [
    ['Рубеж записан. Следующий спуск начнём отсюда.', 'Checkpoint logged. Next descent starts here.'],
    ['На карте новая зарубка.', 'New notch on the map.'],
    ['До этой отметки заново пробиваться не придётся.', 'No need to dig your way back to this mark.'],
    ['Хорошая глубина. Пометил в журнале.', 'Good depth. I’ve marked it in the log.'],
    ['Теперь у спуска новая точка отсчёта.', 'The descent has a new starting point now.'],
    ['Эту отметку оставим для следующей смены.', 'We’ll keep this mark for the next shift.'],
    ['Верхние ряды остаются за спиной. Рубеж сохранён.', 'The upper rows are behind us. Checkpoint saved.'],
    ['Рубеж принят. Мел можно убрать.', 'Checkpoint noted. Put the chalk away.'],
  ],
  victory: [
    ['Ядро проснулось. Подъёмник снова на ходу.', 'The Core is awake. The lift’s running again.'],
    ['Слышишь подъёмник? Вот теперь смена закрыта.', 'Hear the lift? Now that’s the end of a shift.'],
    ['Дошли до ядра. Запишу без сокращений.', 'We reached the Core. I’ll spell it out in the log.'],
    ['На дне теперь не только наша отметка. Там снова работает подъёмник.', 'Our mark isn’t all that’s down there. The lift works again.'],
    ['С деревянной кирки до ядра. Такое в карманном блокноте не уместишь.', 'From a wooden pick to the Core. That won’t fit in a pocket notebook.'],
    ['Убери кирку на верстак. Сегодня она своё сделала.', 'Put the pick on the bench. It’s done its work today.'],
    ['Впервые за долгое время мне нравится этот гул из шахты.', 'For once, I like the sound coming up from the shaft.'],
    ['За такую смену и чай можно заново заварить.', 'A shift like that deserves a fresh pot of tea.'],
  ],
};

},
"./yandex.cjs": function(module,exports,require){
const GOLD_PRODUCT='gold_x3_forever';
const AD_INTERVAL=300;

function createPlatform(sdk,onChange=()=>{},setBlocked=()=>{}){
  let payments, product, owned=false, busy=false;
  const ad=sdk?.adv;
  function lock(value){busy=value;setBlocked(value);onChange();}
  async function restore(){
    if(!sdk?.getPayments)return;
    payments=await sdk.getPayments({signed:false});
    const purchases=await payments.getPurchases();
    owned=purchases.some(item=>item.productID===GOLD_PRODUCT);
    onChange();
    if(!owned)product=(await payments.getCatalog()).find(item=>item.id===GOLD_PRODUCT);
    onChange();
  }
  async function buy(){
    if(busy||owned||!product?.price)return false;
    lock(true);
    try{
      const purchase=await payments.purchase({id:GOLD_PRODUCT});
      owned=purchase.productID===GOLD_PRODUCT;
      return owned;
    }catch{
      try{await restore();}catch{}
      return owned;
    }finally{lock(false);}
  }
  function advertise(rewarded,onReward=()=>{},onOpen=()=>{}){
    const method=rewarded?'showRewardedVideo':'showFullscreenAdv';
    if(busy||typeof ad?.[method]!=='function')return Promise.resolve(false);
    lock(true);
    return new Promise(resolve=>{
      let granted=false, finished=false, opened=false;
      const finish=shown=>{
        if(finished)return;
        finished=true;
        lock(false);
        resolve(Boolean(shown));
      };
      try{
        ad[method]({callbacks:{
          onOpen(){if(!finished&&!opened){opened=true;onOpen();}},
          onRewarded(){if(rewarded&&!finished&&!granted){granted=true;onReward();}},
          onClose(shown){finish(rewarded?granted:shown);},
          onError(){finish(rewarded&&granted);},
          onOffline(){finish(false);},
        }});
      }catch{finish(rewarded&&granted);}
    });
  }
  return {restore,buy,advertise,get busy(){return busy;},get owned(){return owned;},get price(){return product?.price;},get currencyIcon(){return product?.getPriceCurrencyImage?.('small');},get rewarded(){return typeof ad?.showRewardedVideo==='function';},get fullscreen(){return typeof ad?.showFullscreenAdv==='function';}};
}

function createAdClock(){
  let left=AD_INTERVAL;
  return {
    advance(seconds){left=Math.max(0,left-seconds);},
    get due(){return left===0;},
    reset(){left=AD_INTERVAL;},
  };
}

function creditGold(state,run){
  state.money+=(run.earned-(run.credited??0))*(run.goldMultiplier??1);
  run.credited=run.earned;
}

function rewardGold(state,run){
  if(!run.done||run.earned<=0||run.goldMultiplier===3||run.rewarded)return false;
  run.rewarded=true;
  state.money+=2*run.earned;
  return true;
}

module.exports={createPlatform,createAdClock,creditGold,rewardGold,GOLD_PRODUCT};

},
"./vk.cjs": function(module,exports,require){
async function initVK(bridge){
  await bridge.send('VKWebAppInit');
  const adv={};
  function show(format,callbacks,checked=false){
    void (async()=>{
      try{
        if(!checked&&!(await bridge.send('VKWebAppCheckNativeAds',{ad_format:format})).result){callbacks.onClose(false);return;}
        callbacks.onOpen();
        const {result}=await bridge.send('VKWebAppShowNativeAds',{ad_format:format});
        if(result&&format==='reward')callbacks.onRewarded();
        callbacks.onClose(result===true);
      }catch{callbacks.onError();}
    })();
  }
  const entitlement=async()=>{
    const endpoint=document.querySelector('meta[name="vk-entitlement-url"]')?.content;
    if(!endpoint)throw Error('VK payments are not configured');
    const url=new URL(endpoint,location.href);
    url.search=location.search;
    const response=await fetch(url,{cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
    if(!response.ok)throw Error('VK entitlement');
    return response.json();
  };
  return {
    adv,
    isVK:true,
    async getPayments(){
      return {
        async getPurchases(){return (await entitlement()).owned?[{productID:'gold_x3_forever'}]:[];},
        async getCatalog(){
          const {price}=await entitlement();
          return Number.isSafeInteger(price)&&price===25?[{id:'gold_x3_forever',price:'25 голосов'}]:[];
        },
        async purchase({id}){
          await bridge.send('VKWebAppShowOrderBox',{type:'item',item:id});
          for(let attempt=0;attempt<4;attempt++){
            if((await entitlement()).owned)return {productID:id};
            if(attempt<3)await new Promise(resolve=>setTimeout(resolve,750));
          }
          throw Error('VK purchase not confirmed');
        },
      };
    },
    async checkReward(){
      let rewardAvailable=false;
      try{rewardAvailable=(await bridge.send('VKWebAppCheckNativeAds',{ad_format:'reward'})).result===true;}catch{}
      if(rewardAvailable)adv.showRewardedVideo=({callbacks})=>show('reward',callbacks,true);
      else delete adv.showRewardedVideo;
    },
    enableInterstitial(){adv.showFullscreenAdv=({callbacks})=>show('interstitial',callbacks);},
  };
}
function canRewardVK(run){
  return run.done&&!run.exited&&Boolean(run.cleared||run.win||run.hp<=0);
}

module.exports={initVK,canRewardVK};

},
"./vk-save.cjs": function(module,exports,require){
const KEY='campaign_v1';

function createVkSave(bridge,user,validate,storage){
  const localKey=`to-the-core-vk-${user}`;
  let latest, synced='', loaded=false, pending;
  function parse(raw){
    const save=JSON.parse(raw);
    if(!Number.isSafeInteger(save.updated)||save.updated<1)throw Error('VK save timestamp');
    return {updated:save.updated,state:validate(save.state)};
  }
  function local(raw){try{storage.setItem(localKey,raw);}catch{}}
  async function restore(){
    try{latest=parse(storage.getItem(localKey));}catch{}
    try{
      const {keys}=await bridge.send('VKWebAppStorageGet',{keys:[KEY]});
      const raw=keys.find(entry=>entry.key===KEY)?.value;
      if(raw){
        const remote=parse(raw);
        synced=JSON.stringify(remote.state);
        if(!latest||remote.updated>=latest.updated){latest=remote;local(JSON.stringify(remote));}
      }
      loaded=true;
    }catch{}
    return latest?.state;
  }
  function save(state){
    // Save times as whole seconds to fit VK Storage without dropping victory history.
    const compact={...state,levels:undefined,seconds:Math.floor(state.seconds),history:state.history.map(Math.floor)};
    if(JSON.stringify(compact)===JSON.stringify(latest?.state))return;
    latest={updated:Math.max(Date.now(),(latest?.updated??0)+1),state:compact};
    local(JSON.stringify(latest));
  }
  async function flush(){
    if(!loaded||pending||!latest)return;
    const current=latest;
    const state=JSON.stringify(current.state);
    const value=JSON.stringify(current);
    if(state===synced||value.length>2236)return;
    pending=(async()=>{
      try{if((await bridge.send('VKWebAppStorageSet',{key:KEY,value})).result===true)synced=state;}catch{}
    })();
    try{await pending;}finally{pending=null;}
  }
  return {restore,save,flush};
}

module.exports={createVkSave};

}}; const cache={}; function require(id){if(!cache[id]){const module={exports:{}};cache[id]=module;modules[id](module,module.exports,require);}return cache[id].exports;} require('./main.cjs'); })();
