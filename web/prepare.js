import {getJson} from './dom.js';

// 每个功能的按需资源：脚本 chunk 与数据地址。路线数据全局共享，时段数据按服务区分。
const features={
  route:{
    script:()=>import('./features/wayfinding.js'),
    data:()=>'/data/graph',
  },
  slots:{
    script:()=>import('./features/timetable.js'),
    data:service=>'/data/windows/'+encodeURIComponent(service.id),
  },
};

const names=Object.keys(features);

// 条件化资源准备。仅在首页就绪、用户表现出意图且实测网络允许时，
// 为至多一个功能提前取数；意图变化或用户改选时中止在途准备，
// 已完成的准备结果由点击直接复用，不重复下载。
export function createPreparation(overrides={}) {
  const config={
    enabled:true,
    delayMs:1200,
    hoverDelayMs:250,
    slowHomeDataMs:60,
    ...overrides,
  };
  for(const key of ['delayMs','hoverDelayMs','slowHomeDataMs']) {
    if(!Number.isFinite(config[key])||config[key]<0) throw new Error('准备配置无效 '+key);
  }
  const events=[];
  const scripts=new Map();
  const dataCache=new Map();
  const state={
    service:null,
    intent:'route',
    current:null,
    timer:null,
    homeDataMs:null,
    featureOpen:false,
  };

  function log(type,feature) {
    events.push({type,feature,t:performance.now()});
  }

  function loadScript(feature) {
    if(!scripts.has(feature)) scripts.set(feature,features[feature].script());
    return scripts.get(feature);
  }

  function loadData(feature,service,trigger) {
    const url=features[feature].data(service);
    const existing=dataCache.get(url);
    if(existing&&!existing.aborted) return existing.promise;
    const entry={feature,trigger,controller:new AbortController(),aborted:false,settled:false};
    entry.promise=getJson(url,{signal:entry.controller.signal});
    entry.promise.then(()=>{entry.settled=true;},()=>{entry.settled=true;});
    dataCache.set(url,entry);
    return entry.promise;
  }

  function networkAllowed() {
    const connection=navigator.connection;
    if(connection?.saveData) return false;
    if(connection?.effectiveType&&/(^|-)2g$/.test(connection.effectiveType)) return false;
    if(state.homeDataMs!==null&&state.homeDataMs>config.slowHomeDataMs) return false;
    return true;
  }

  function eligible() {
    return config.enabled&&state.service&&!state.featureOpen&&state.current===null&&
      document.visibilityState==='visible'&&networkAllowed();
  }

  function clearTimer() {
    if(state.timer!==null) {
      clearTimeout(state.timer);
      state.timer=null;
    }
  }

  function beginPrepare(feature) {
    state.current=feature;
    log('prepare-begin',feature);
    const service=state.service;
    Promise.all([loadScript(feature),loadData(feature,service,'prepare')]).then(
      ()=>{
        if(state.current===feature) {
          state.current=null;
          log('prepare-end',feature);
        }
      },
      ()=>{
        if(state.current===feature) {
          state.current=null;
          log('prepare-cancel',feature);
        }
      });
  }

  function schedule(feature,delayMs) {
    clearTimer();
    state.timer=setTimeout(()=>{
      state.timer=null;
      if(eligible()) beginPrepare(feature);
    },delayMs);
  }

  function cancelInFlight() {
    if(state.current===null) return;
    const feature=state.current;
    state.current=null;
    log('prepare-cancel',feature);
    for(const entry of dataCache.values()) {
      if(entry.feature===feature&&entry.trigger==='prepare'&&!entry.settled) {
        entry.aborted=true;
        entry.controller.abort();
      }
    }
  }

  return {
    events,
    // 首页目录数据载入后记录实测耗时，作为弱网判据。
    observeHomeData(durationMs) {
      state.homeDataMs=durationMs;
    },
    // 选中服务：用户开始阅读详情，按当前意图延迟调度准备。
    serviceSelected(service) {
      state.service=service;
      cancelInFlight();
      schedule(state.intent,config.delayMs);
    },
    // 悬停或聚焦某个功能按钮：切换意图并较快准备该功能。
    intend(feature) {
      if(!names.includes(feature)) return;
      state.intent=feature;
      if(state.current!==null&&state.current!==feature) cancelInFlight();
      if(state.current===null) schedule(feature,config.hoverDelayMs);
    },
    // 点击功能：改选其他功能时立即中止在途准备，保证当前操作优先；
    // 本功能已准备或在途的资源直接复用。
    demand(feature,service) {
      clearTimer();
      if(state.current!==null&&state.current!==feature) cancelInFlight();
      state.featureOpen=true;
      return {
        script:loadScript(feature),
        data:loadData(feature,service,'demand'),
      };
    },
    // 功能面板关闭或重新查询：上下文失效，停止在途准备。
    featureClosed() {
      clearTimer();
      cancelInFlight();
      state.featureOpen=false;
      state.service=null;
    },
  };
}
