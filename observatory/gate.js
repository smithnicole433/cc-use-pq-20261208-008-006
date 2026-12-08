import {assetBudget,featureAssets,staticClosure} from '../delivery/compiler.js';

export const limits={
  initialGzip:18000,
  allScriptGzip:35000,
  homeMs:7000,
  searchMs:1500,
  routeMs:3000,
  slotsMs:3000,
  homeTransfer:600000,
  blockingMs:1300,
  cls:0.5,
  extraTransfer:20000,
};

export function validateLimits(raw={}) {
  const result={...limits,...raw};
  for(const [key,value] of Object.entries(result)) {
    if(!Object.hasOwn(limits,key)||!Number.isFinite(value)||value<0) throw new Error('预算无效 '+key);
  }
  return result;
}

export function quantile(values,portion) {
  if(!values.length||!Number.isFinite(portion)||portion<=0||portion>1||
    values.some(value=>!Number.isFinite(value)||value<0)) throw new Error('无效分布');
  const ordered=[...values].sort((a,b)=>a-b);
  return ordered[Math.ceil(portion*ordered.length)-1];
}

function metric(values) {
  return {count:values.length,min:Math.min(...values),p50:quantile(values,.5),p95:quantile(values,.95),max:Math.max(...values)};
}

function evaluate(key,value,budgets) {
  return {metric:key,value,limit:budgets[key],passed:value<=budgets[key]};
}

export function checkFeatureBoundary(sample,manifest,actions,prepare=false) {
  const trace=sample.trace;
  const loaded=new Set(trace.groups.home.scriptNames);
  const expected=staticClosure(manifest,manifest.entrance);
  if(loaded.size!==expected.size||[...loaded].some(name=>!expected.has(name))) {
    throw new Error('实际首屏脚本不符合静态依赖');
  }
  const classification=trace.preparation?.perResource??[];
  const classified=new Map(classification.map(item=>[item.name,item]));
  if((trace.resources??[]).some(item=>item.phase==='home'&&classified.get(item.name)?.feature)) {
    throw new Error('首屏阶段出现功能资源');
  }
  const searchExtra=trace.groups.search.scriptNames.filter(name=>!loaded.has(name));
  for(const name of searchExtra) {
    if(!prepare||classified.get(name)?.trigger!=='prepare') throw new Error('查询时出现非预期功能脚本');
    loaded.add(name);
  }
  for(const item of classification) {
    if(!item.feature) continue;
    if(item.trigger==='prepare') {
      if(!prepare) throw new Error('未启用准备却出现准备资源 '+item.name);
    } else if(item.trigger==='demand') {
      if(!actions.includes(item.feature)) throw new Error('非选择功能出现请求 '+item.name);
    } else if(item.trigger!=='initial') {
      throw new Error('功能资源无法归类 '+item.name);
    }
  }
  for(const action of actions) {
    const allowed=featureAssets(manifest,action);
    const observed=trace.groups[action].scriptNames;
    const fresh=new Set(observed.filter(name=>!loaded.has(name)));
    const needed=new Set([...allowed].filter(name=>!loaded.has(name)));
    if(fresh.size!==needed.size||[...fresh].some(name=>!needed.has(name))) {
      throw new Error('功能脚本边界不符 '+action);
    }
    for(const name of observed) loaded.add(name);
    if(action==='route'&&!sample.requests.some(request=>request.path==='/data/graph'&&request.status===200)) {
      throw new Error('路线数据未实际加载');
    }
    if(action==='slots'&&!sample.requests.some(request=>request.path.startsWith('/data/windows/')&&request.status===200)) {
      throw new Error('时段数据未实际加载');
    }
  }
  for(const action of ['route','slots'].filter(action=>!actions.includes(action))) {
    if(trace.groups[action].scriptNames.length||trace.groups[action].dataBytes) throw new Error('非选择功能出现请求');
  }
  const completed=new Set();
  for(const request of sample.requests) {
    if(request.status==='aborted') {
      const feature=request.path==='/data/graph'?'route':
        request.path.startsWith('/data/windows/')?'slots':null;
      const cancelled=feature!==null&&
        (trace.preparation?.windows?.[feature]??[]).some(item=>item.cancelled);
      if(!cancelled) throw new Error('出现未预期的中止请求 '+request.path);
      continue;
    }
    if(![200,204].includes(request.status)) throw new Error('实验出现未成功请求');
    if(request.path.startsWith('/data/')) {
      if(completed.has(request.path)) throw new Error('重复下载数据资源 '+request.path);
      completed.add(request.path);
    }
  }
}

export function evaluateScenario(spec,samples,manifest,budgets,prepare=false) {
  const ids=new Set();
  const versions=new Set();
  for(const sample of samples) {
    if(sample.name!==spec.name||sample.identity!==manifest.identity||sample.layout!==manifest.layout||
        (sample.prepare??false)!==prepare||
        !Number.isInteger(sample.sample)||sample.sample<1||sample.sample>spec.samples||ids.has(sample.sample)) {
      throw new Error('样本与工况或构建不匹配');
    }
    ids.add(sample.sample);
    versions.add(sample.browser);
    const phases=sample.trace.segments.map(item=>item.phase);
    if(JSON.stringify(phases)!==JSON.stringify(['home','search',...spec.actions])) throw new Error('工况动作不匹配');
    checkFeatureBoundary(sample,manifest,spec.actions,prepare);
  }
  if(ids.size!==spec.samples||versions.size!==1) throw new Error('样本缺失或浏览器版本混用');
  const distributions={};
  for(const phase of ['home','search',...spec.actions]) {
    distributions[phase+'Ms']=metric(samples.map(sample=>sample.trace.segments.find(item=>item.phase===phase).duration));
  }
  distributions.homeTransfer=metric(samples.map(sample=>sample.trace.navigationBytes+sample.trace.groups.home.transferred));
  distributions.blockingMs=metric(samples.map(sample=>Object.values(sample.trace.blocking)
    .reduce((sum,item)=>sum+item.blocking,0)));
  distributions.cls=metric(samples.map(sample=>sample.trace.cls));
  distributions.extraTransfer=metric(samples.map(sample=>sample.trace.preparation?.extraTransfer??0));
  const preparation={prepared:0,demand:0,wasted:0,extraTransfer:0};
  for(const sample of samples) {
    preparation.extraTransfer+=sample.trace.preparation?.extraTransfer??0;
    for(const item of sample.trace.preparation?.perResource??[]) {
      if(item.trigger==='prepare') {
        preparation.prepared++;
        if(!item.used) preparation.wasted++;
      } else if(item.trigger==='demand') preparation.demand++;
    }
  }
  const checks=Object.entries(distributions).map(([key,value])=>evaluate(key,value.p95,budgets));
  return {
    spec,browser:[...versions][0],distributions,checks,preparation,
    passed:checks.every(item=>item.passed),
  };
}

export function gateBuild(manifest,specs,samples,input,prepare=false) {
  const budgets=validateLimits(input);
  const assets=assetBudget(manifest);
  const assetChecks=['initialGzip','allScriptGzip'].map(key=>evaluate(key,assets[key],budgets));
  if(samples.some(sample=>!specs.some(spec=>spec.name===sample.name))) throw new Error('未知样本工况');
  const scenarios=specs.map(spec=>evaluateScenario(spec,samples.filter(item=>item.name===spec.name),manifest,budgets,prepare));
  return {
    assets,budgets,assetChecks,scenarios,prepare,
    passed:assetChecks.every(item=>item.passed)&&scenarios.every(item=>item.passed),
  };
}

export function compareBuilds(baseline,candidate,baselineSamples,candidateSamples) {
  if(baseline.scenarios.length!==candidate.scenarios.length||
      baselineSamples.length!==candidateSamples.length) throw new Error('比较样本数量不匹配');
  const scenarios=baseline.scenarios.map((old,index)=>{
    const next=candidate.scenarios[index];
    if(JSON.stringify(old.spec)!==JSON.stringify(next.spec)||old.browser!==next.browser) {
      throw new Error('比较工况或浏览器不匹配');
    }
    const deltas={};
    for(const [key,value] of Object.entries(old.distributions)) {
      deltas[key]=next.distributions[key].p95-value.p95;
    }
    for(const sample of baselineSamples.filter(item=>item.name===old.spec.name)) {
      const match=candidateSamples.find(item=>item.name===sample.name&&item.sample===sample.sample);
      if(!match||JSON.stringify(sample.observed)!==JSON.stringify(match.observed)) {
        throw new Error('构建之间业务结果不一致 '+sample.name);
      }
    }
    return {name:old.spec.name,deltas};
  });
  return {
    baseline:baseline.assets.identity,candidate:candidate.assets.identity,
    initialGzipDelta:candidate.assets.initialGzip-baseline.assets.initialGzip,
    allGzipDelta:candidate.assets.allScriptGzip-baseline.assets.allScriptGzip,
    scenarios,
  };
}
