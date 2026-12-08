import {categories,listServices,isOpen,parseClock,timeLabel} from '../domain/community.js';
import {make,field,button,select,getJson,alertText,marker} from './dom.js';
import {createPreparation} from './prepare.js';

const preparation=createPreparation(window.GUIDE_PREPARE??{});
window.guidePrepare={events:preparation.events};

const list=document.getElementById('facility-list');
const panel=document.getElementById('feature-panel');
const filter=document.getElementById('filters');
const status=document.getElementById('status');
const controls=document.getElementById('view-controls');
const count=document.getElementById('facility-count');
const title=document.getElementById('selected-title');

const state={
  services:[],
  criteria:{day:1,minutes:600,category:'',text:'',openOnly:false,accessibleOnly:false},
  service:null,
  feature:null,
  route:null,
  generation:0,
};

const day=select(Array.from({length:7},(_,i)=>({value:i+1,label:'周'+['一','二','三','四','五','六','日'][i]})),'day',1);
const clock=make('input','',{type:'time',id:'clock',value:'10:00'});
const category=select([{value:'',label:'全部'},...categories.map(value=>({value,label:value}))],'category','');
const query=make('input','',{type:'search',id:'query',placeholder:'搜索服务'});
const openOnly=make('input','',{type:'checkbox',id:'open-only'});
const accessibleOnly=make('input','',{type:'checkbox',id:'accessible-only'});
filter.append(field('日期',day),field('计划到访',clock),field('服务类别',category),
  field('关键词',query),field('仅开放',openOnly),field('无台阶服务',accessibleOnly),
  make('button','查询',{type:'submit',id:'search'}));

function setStatus(text) {
  status.textContent=text;
}

function updateControls() {
  controls.replaceChildren();
  if (!state.service) return;
  controls.append(button('路线规划','route-view'),button('服务时段','slots-view'),button('返回列表','close-view'));
}

function drawCards() {
  const all=listServices(state.services,state.criteria);
  count.textContent=all.length+' 处服务';
  count.dataset.total=all.length;
  const fragment=document.createDocumentFragment();
  for (const service of all) {
    const card=make('article','',{class:'facility','data-facility':service.id});
    const open=isOpen(service,state.criteria.day,state.criteria.minutes);
    card.append(make('span',service.category,{class:'category'}),make('h2',service.title),
      make('p',service.description),make('p',timeLabel(service.opens)+'–'+timeLabel(service.closes)),
      make('span',open?'开放中':'未开放',{class:open?'badge open':'badge','data-open':open}),
      button('查看服务',undefined,{'data-service':service.id}));
    fragment.append(card);
  }
  if (!all.length) fragment.append(make('p','没有符合条件的服务'));
  list.replaceChildren(fragment);
  return all;
}

function closeFeature() {
  state.generation++;
  state.feature=null;
  state.service=null;
  state.route=null;
  preparation.featureClosed();
  panel.hidden=true;
  panel.replaceChildren();
  controls.replaceChildren();
  title.textContent='';
}

function selectService(id) {
  const service=state.services.find(item=>item.id===id);
  if (!service) return;
  state.generation++;
  state.feature=null;
  state.service=service;
  state.route=null;
  preparation.featureClosed();
  preparation.serviceSelected(service);
  title.textContent=service.title;
  panel.hidden=false;
  panel.replaceChildren(make('p','请选择路线规划或服务时段。'));
  updateControls();
  setStatus('已选择 '+service.title);
}

async function displayFeature(feature) {
  const service=state.service;
  if (!service) return;
  const generation=++state.generation;
  state.feature=feature;
  panel.hidden=false;
  panel.replaceChildren(make('p','正在加载…',{role:'status',class:'loading'}));
  panel.dataset.ready='false';
  marker(feature+'-load-begin');
  const load=preparation.demand(feature,service);
  try {
    if (feature==='route') {
      const [module,graph]=await Promise.all([load.script,load.data]);
      if (state.generation!==generation) return;
      module.mountWayfinding(panel,{service,criteria:state.criteria,graph,onCalculated(result){state.route=result;}});
    } else if (feature==='slots') {
      const [module,windows]=await Promise.all([load.script,load.data]);
      if (state.generation!==generation) return;
      module.mountTimetable(panel,{service,criteria:state.criteria,windows,
        travelSeconds:state.route?.status==='reachable'?state.route.seconds:null});
    } else throw new Error('未知服务功能');
    panel.dataset.ready='true';
    marker(feature+'-load-end');
  } catch(error) {
    if (state.generation!==generation) return;
    panel.dataset.ready='error';
    alertText(panel,error.message);
    setStatus('加载失败，可重新选择功能');
  }
}

filter.addEventListener('submit',event=>{
  event.preventDefault();
  marker('search-begin');
  try {
    state.criteria={day:Number(day.value),minutes:parseClock(clock.value),category:category.value,text:query.value,
      openOnly:openOnly.checked,accessibleOnly:accessibleOnly.checked};
    drawCards();
    closeFeature();
    setStatus('已更新查询结果');
    marker('search-end');
  } catch(error) {
    setStatus(error.message);
  }
});

list.addEventListener('click',event=>{
  const id=event.target.closest('[data-service]')?.dataset.service;
  if (id) selectService(id);
});

controls.addEventListener('click',event=>{
  const action=event.target.closest('button')?.id;
  if (action==='route-view') void displayFeature('route');
  else if (action==='slots-view') void displayFeature('slots');
  else if (action==='close-view') closeFeature();
});

function intendFrom(event) {
  const action=event.target.closest('button')?.id;
  if (action==='route-view') preparation.intend('route');
  else if (action==='slots-view') preparation.intend('slots');
}
controls.addEventListener('pointerover',intendFrom);
controls.addEventListener('focusin',intendFrom);

function homeDataDuration() {
  const entry=performance.getEntriesByType('resource')
    .find(item=>item.name.endsWith('/data/services'));
  return entry?entry.duration:null;
}

async function boot() {
  marker('guide-begin');
  try {
    const data=await getJson('/data/services');
    state.services=data.services;
    drawCards();
    document.body.dataset.ready='true';
    setStatus('服务信息已载入');
    preparation.observeHomeData(homeDataDuration());
    marker('guide-ready');
  } catch(error) {
    document.body.dataset.ready='error';
    alertText(list,error.message);
    setStatus('无法加载服务');
  }
}
void boot();
