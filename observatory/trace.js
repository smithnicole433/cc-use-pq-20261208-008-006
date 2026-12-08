export const phases=['home','search','route','slots'];

export function observationInit() {
  performance.setResourceTimingBufferSize(10000);
  window.guideObservation={paints:[],largest:[],shifts:[],tasks:[]};
  const types={
    paint:'paints',
    'largest-contentful-paint':'largest',
    'layout-shift':'shifts',
    longtask:'tasks',
  };
  for(const [type,key] of Object.entries(types)) {
    if(!PerformanceObserver.supportedEntryTypes.includes(type)) continue;
    new PerformanceObserver(list=>{
      for(const entry of list.getEntries()){
        window.guideObservation[key].push({
          name:entry.name,start:entry.startTime,duration:entry.duration,
          value:entry.value??null,recent:entry.hadRecentInput??null,
        });
      }
    }).observe({type,buffered:true});
  }
}

export function readObservation() {
  return {
    marks:performance.getEntriesByType('mark').map(item=>({name:item.name,time:item.startTime})),
    resources:performance.getEntriesByType('resource').map(item=>({
      url:item.name,start:item.startTime,duration:item.duration,
      transferred:item.transferSize,encoded:item.encodedBodySize,decoded:item.decodedBodySize,
      deliveryType:item.deliveryType,
    })),
    navigation:performance.getEntriesByType('navigation')[0]?.toJSON(),
    observation:window.guideObservation,
  };
}

function positive(value,label) {
  if(!Number.isFinite(value)||value<0) throw new Error('无效测量 '+label);
  return value;
}

function markEntry(marks,name,pick='first') {
  const found=marks.filter(mark=>mark.name===name);
  if(!found.length) throw new Error('缺少标记 '+name);
  return positive(pick==='last'?found.at(-1).time:found[0].time,name);
}

export function timeSegments(marks,actions) {
  const start=markEntry(marks,'guide-ready');
  const steps=[{phase:'home',begin:0,end:start,duration:start}];
  const sequence=[['search','search-begin','search-end'],
    ...actions.map(action=>[action,action+'-load-begin',action+'-load-end'])];
  let previous=start;
  for(const [phase,beginName,endName] of sequence) {
    const begin=markEntry(marks,beginName);
    const end=markEntry(marks,endName);
    if(begin<previous||end<begin) throw new Error('操作标记顺序错误');
    steps.push({phase,begin,end,duration:end-begin});
    previous=end;
  }
  return steps;
}

export function phaseAt(time,segments) {
  let phase='home';
  for(const step of segments) {
    if(time<step.begin) break;
    phase=step.phase;
  }
  return phase;
}

export function layoutWindows(entries) {
  let total=0;
  let maximum=0;
  let windowStart=null;
  let last=null;
  for(const entry of [...entries].sort((a,b)=>a.start-b.start)) {
    if(entry.recent) continue;
    positive(entry.start,'layout.start');
    const score=positive(entry.value,'layout.value');
    if(windowStart===null||entry.start-last>1000||entry.start-windowStart>5000) {
      total=0;
      windowStart=entry.start;
    }
    total+=score;
    maximum=Math.max(maximum,total);
    last=entry.start;
  }
  return maximum;
}

export function resourceRecords(raw,origin,manifest,segments) {
  return raw.map(entry=>{
    const uri=new URL(entry.url);
    if(uri.origin!==origin) throw new Error('跨站资源不能计入实验');
    const name=uri.pathname.slice(1);
    const asset=manifest.assets[name];
    const decoded=positive(entry.decoded,'decoded');
    if(asset&&asset.bytes!==decoded) throw new Error('浏览器资源长度不符 '+name);
    return {
      name,
      type:asset?.kind??(name.startsWith('data/')?'data':'other'),
      phase:phaseAt(positive(entry.start,'resource.start'),segments),
      start:entry.start,
      duration:positive(entry.duration,'resource.duration'),
      transferred:positive(entry.transferred,'transferred'),
      encoded:positive(entry.encoded,'encoded'),
      decoded,
      cache:entry.transferred===0&&entry.encoded>0,
    };
  });
}

export function groupResources(resources) {
  const groups=Object.fromEntries(phases.map(phase=>[phase,{
    transferred:0,scriptBytes:0,dataBytes:0,scriptNames:[],requests:0,cacheHits:0,
  }]));
  for(const item of resources) {
    const group=groups[item.phase];
    if(!group) throw new Error('资源阶段无效');
    group.transferred+=item.transferred;
    group.requests++;
    if(item.cache) group.cacheHits++;
    if(item.type==='script') {
      group.scriptBytes+=item.transferred;
      group.scriptNames.push(item.name);
    } else if(item.type==='data') group.dataBytes+=item.transferred;
  }
  return groups;
}

export function taskMetrics(entries,segments) {
  const totals=Object.fromEntries(phases.map(phase=>[phase,{tasks:0,blocking:0,max:0}]));
  for(const item of entries) {
    const group=totals[phaseAt(item.start,segments)];
    const duration=positive(item.duration,'task.duration');
    group.tasks++;
    group.blocking+=Math.max(0,duration-50);
    group.max=Math.max(group.max,duration);
  }
  return totals;
}

export function calculateTrace(raw,origin,manifest,actions) {
  const segments=timeSegments(raw.marks,actions);
  const resources=resourceRecords(raw.resources,origin,manifest,segments);
  const observations=raw.observation;
  const largest=observations.largest.map(item=>positive(item.start,'largest'));
  const paints=observations.paints.map(item=>({name:item.name,time:positive(item.start,'paint')}));
  const fcp=paints.find(item=>item.name==='first-contentful-paint')?.time??null;
  const stageShifts=Object.fromEntries(phases.map(phase=>[
    phase,layoutWindows(observations.shifts.filter(item=>phaseAt(item.start,segments)===phase)),
  ]));
  return {
    segments,resources,groups:groupResources(resources),
    blocking:taskMetrics(observations.tasks,segments),
    cls:layoutWindows(observations.shifts),
    stageShifts,
    fcp,
    lcp:largest.length?Math.max(...largest):null,
    navigationBytes:positive(raw.navigation.transferSize,'navigation'),
    paints,
    rawShifts:observations.shifts,
    rawTasks:observations.tasks,
    marks:raw.marks,
  };
}
