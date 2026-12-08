import {test} from 'node:test';
import assert from 'node:assert/strict';
import {timeSegments,phaseAt,layoutWindows,resourceRecords,groupResources,taskMetrics,
  classifyPreparation,featureOfResource} from '../observatory/trace.js';
import {quantile,validateLimits,checkFeatureBoundary,evaluateScenario,compareBuilds} from '../observatory/gate.js';

const marks=[
  {name:'guide-ready',time:50},{name:'search-begin',time:55},{name:'search-end',time:60},
  {name:'route-load-begin',time:70},{name:'route-load-end',time:120},
  {name:'slots-load-begin',time:130},{name:'slots-load-end',time:160},
];
const manifest={identity:'test',layout:'lazy',entrance:'code/shell.js',features:{route:'code/route.js',slots:'code/slots.js'},assets:{
  'code/shell.js':{kind:'script',bytes:100,imports:['code/shared.js'],dynamic:['code/route.js','code/slots.js']},
  'code/shared.js':{kind:'script',bytes:50,imports:[],dynamic:[]},
  'code/route.js':{kind:'script',bytes:200,imports:['code/shared.js'],dynamic:[]},
  'code/slots.js':{kind:'script',bytes:120,imports:['code/shared.js'],dynamic:[]},
}};
const origin='http://127.0.0.1:4567';
const segments=timeSegments(marks,['route','slots']);
function resource(name,start,decoded,transferred=100,encoded=50) {
  return {url:origin+'/'+name,start,duration:7,transferred,encoded,decoded};
}
const records=resourceRecords([
  resource('code/shell.js',1,100),resource('code/shared.js',2,50),
  resource('data/services',10,1000,1200,1000),
  resource('favicon.ico',54,0,0,0),
  resource('code/route.js',72,200),
  resource('data/graph',77,2000,2300,2000),
  resource('code/slots.js',131,120),
  resource('data/windows/care',136,300,600,300),
],origin,manifest,segments);
function sample(number=1) {
  return {
    identity:'test',layout:'lazy',name:'check',sample:number,browser:'141',
    observed:{route:{status:'reachable'}},
    trace:{segments,groups:groupResources(records),blocking:taskMetrics([],segments),cls:.025,navigationBytes:500},
    requests:[{path:'/data/graph',status:200},{path:'/data/windows/care',status:200}],
  };
}

test('time segments use verified action boundaries, assign requests by start',()=>{
  assert.deepEqual(segments,[
    {phase:'home',begin:0,end:50,duration:50},
    {phase:'search',begin:55,end:60,duration:5},
    {phase:'route',begin:70,end:120,duration:50},
    {phase:'slots',begin:130,end:160,duration:30},
  ]);
  assert.equal(phaseAt(54,segments),'home');
  assert.equal(phaseAt(55,segments),'search');
  assert.equal(phaseAt(65,segments),'search');
  assert.equal(phaseAt(70,segments),'route');
  assert.equal(phaseAt(140,segments),'slots');
  assert.throws(()=>timeSegments(marks.slice(0,-1),['route','slots']),/缺少标记/);
  assert.throws(()=>timeSegments(marks,['slots','route']),/顺序/);
  assert.throws(()=>timeSegments([{name:'guide-ready',time:-1}],[]),/无效测量/);
});

test('preparation classification separates prepared, demand and unused resources',()=>{
  const prepMarks=[
    {name:'guide-ready',time:50},
    {name:'search-begin',time:55},{name:'search-end',time:58},
    {name:'route-load-begin',time:200},{name:'route-load-end',time:260},
  ];
  const events=[
    {type:'prepare-begin',feature:'route',t:60},
    {type:'prepare-end',feature:'route',t:150},
    {type:'prepare-begin',feature:'slots',t:160},
    {type:'prepare-cancel',feature:'slots',t:170},
  ];
  const res=(name,start,transferred=100)=>({
    name,start,transferred,
    type:name.endsWith('.js')?'script':name.startsWith('data/')?'data':'other',
  });
  const base=[
    res('code/shell.js',5),res('data/services',10,300),
    res('code/route.js',70),res('data/graph',80,200),res('code/slots.js',165,120),
  ];
  const result=classifyPreparation(base,events,prepMarks,manifest);
  const byName=new Map(result.perResource.map(item=>[item.name,item]));
  assert.deepEqual(byName.get('code/shell.js'),{name:'code/shell.js',feature:null,trigger:'initial',used:null});
  assert.deepEqual(byName.get('code/route.js'),{name:'code/route.js',feature:'route',trigger:'prepare',used:true});
  assert.deepEqual(byName.get('data/graph'),{name:'data/graph',feature:'route',trigger:'prepare',used:true});
  assert.deepEqual(byName.get('code/slots.js'),{name:'code/slots.js',feature:'slots',trigger:'prepare',used:false});
  assert.deepEqual(result.wasted,['code/slots.js']);
  assert.equal(result.extraTransfer,120);
  assert.equal(result.preparedBytes,420);
  assert.equal(result.demandBytes,0);
  assert.equal(result.windows.route[0].cancelled,false);
  assert.equal(result.windows.slots[0].cancelled,true);
  const reused=classifyPreparation(
    [...base,res('data/windows/care',310,150)],events,
    [...prepMarks,{name:'slots-load-begin',time:300},{name:'slots-load-end',time:360}],manifest);
  const reusedByName=new Map(reused.perResource.map(item=>[item.name,item]));
  assert.equal(reusedByName.get('code/slots.js').used,true,'稍后被打开功能的准备结果属于合理复用');
  assert.equal(reusedByName.get('data/windows/care').trigger,'demand');
  assert.equal(reused.extraTransfer,0);
  assert.equal(reused.demandBytes,150);
});

test('preparation classification rejects early, malformed or unclassifiable evidence',()=>{
  const marks=[{name:'guide-ready',time:50}];
  const res=(name,start)=>({name,start,transferred:10,type:name.endsWith('.js')?'script':'data'});
  assert.equal(featureOfResource(manifest,'code/route.js','script'),'route');
  assert.equal(featureOfResource(manifest,'code/shared.js','script'),null);
  assert.equal(featureOfResource(manifest,'data/graph','data'),'route');
  assert.equal(featureOfResource(manifest,'data/windows/care','data'),'slots');
  assert.equal(featureOfResource(manifest,'data/services','data'),null);
  assert.throws(()=>classifyPreparation([],[
    {type:'prepare-begin',feature:'route',t:40},
    {type:'prepare-end',feature:'route',t:45},
  ],marks,manifest),/早于首页就绪/);
  assert.throws(()=>classifyPreparation([],[{type:'prepare-end',feature:'route',t:60}],marks,manifest),/顺序/);
  assert.throws(()=>classifyPreparation([],[
    {type:'prepare-begin',feature:'route',t:60},
    {type:'prepare-begin',feature:'route',t:70},
  ],marks,manifest),/重复准备/);
  assert.throws(()=>classifyPreparation([],[{type:'hover',feature:'route',t:60}],marks,manifest),/无效准备事件/);
  assert.throws(()=>classifyPreparation([],[{type:'prepare-begin',feature:'other',t:60}],marks,manifest),/无效准备事件/);
  const open=classifyPreparation([res('code/route.js',70)],[
    {type:'prepare-begin',feature:'route',t:60},
  ],marks,manifest);
  assert.equal(open.windows.route[0].end,null,'页面提前结束时准备窗口保持开放');
  assert.equal(open.perResource[0].trigger,'prepare');
  const unexpected=classifyPreparation([res('code/slots.js',59)],[],marks,manifest);
  assert.equal(unexpected.perResource[0].trigger,'unexpected');
});

test('layout shift session window ignores recent inputs and resets at time gap or window length',()=>{
  const entries=[
    {start:0,value:.04,recent:false},{start:500,value:.03,recent:false},
    {start:600,value:.5,recent:true},{start:1600,value:.11,recent:false},
    {start:2400,value:.04,recent:false},{start:3200,value:.02,recent:false},
    {start:4000,value:.01,recent:false},{start:4800,value:.02,recent:false},
    {start:5600,value:.03,recent:false},{start:6400,value:.05,recent:false},
    {start:6601,value:.05,recent:false},
  ];
  assert.ok(Math.abs(layoutWindows(entries)-.28)<1e-9);
  assert.equal(layoutWindows([]),0);
  assert.equal(layoutWindows([{start:0,value:1,recent:true}]),0);
  assert.throws(()=>layoutWindows([{start:1,value:-1,recent:false}]),/无效/);
  assert.equal(layoutWindows([{start:2000,value:.2,recent:false},{start:0,value:.1,recent:false}]),.2);
});

test('transfer accounting includes data and zero-body favicon is not a cache hit',()=>{
  const grouped=groupResources(records);
  assert.equal(grouped.home.transferred,1400);
  assert.equal(grouped.home.scriptBytes,200);
  assert.equal(grouped.home.dataBytes,1200);
  assert.equal(grouped.home.cacheHits,0);
  assert.deepEqual(grouped.home.scriptNames,['code/shell.js','code/shared.js']);
  assert.equal(grouped.route.requests,2);
  assert.equal(grouped.route.dataBytes,2300);
  assert.deepEqual(grouped.slots.scriptNames,['code/slots.js']);
  const cached=resourceRecords([resource('code/shared.js',20,50,0,50)],origin,manifest,segments);
  assert.equal(cached[0].cache,true);
  assert.equal(groupResources(cached).home.cacheHits,1);
  assert.throws(()=>resourceRecords([resource('code/route.js',72,199)],origin,manifest,segments),/长度/);
  assert.throws(()=>resourceRecords([{...resource('code/route.js',72,200),url:'http://other/test.js'}],origin,manifest,segments),/跨站/);
  assert.throws(()=>resourceRecords([resource('data/services',-1,20)],origin,manifest,segments),/无效测量/);
  assert.throws(()=>groupResources([{...records[0],phase:'unexpected'}]),/阶段/);
});

test('long task metrics count blocking across stages without double counting',()=>{
  const totals=taskMetrics([
    {start:10,duration:90},{start:55,duration:80},{start:74,duration:120},
    {start:75,duration:40},{start:130,duration:55},
  ],segments);
  assert.deepEqual(totals.home,{tasks:1,blocking:40,max:90});
  assert.deepEqual(totals.search,{tasks:1,blocking:30,max:80});
  assert.deepEqual(totals.route,{tasks:2,blocking:70,max:120});
  assert.deepEqual(totals.slots,{tasks:1,blocking:5,max:55});
  assert.throws(()=>taskMetrics([{start:5,duration:-1}],segments),/无效/);
});

test('feature boundary rejects premature or absent feature resources and HTTP failures',()=>{
  const original=sample();
  checkFeatureBoundary(original,manifest,['route','slots']);
  const early=structuredClone(original);
  early.trace.groups.home.scriptNames.push('code/route.js');
  assert.throws(()=>checkFeatureBoundary(early,manifest,['route','slots']),/首屏/);
  const missed=structuredClone(original);
  missed.trace.groups.route.scriptNames=[];
  assert.throws(()=>checkFeatureBoundary(missed,manifest,['route','slots']),/功能脚本/);
  const wrong=structuredClone(original);
  wrong.trace.groups.route.scriptNames.push('code/slots.js');
  assert.throws(()=>checkFeatureBoundary(wrong,manifest,['route','slots']),/功能脚本/);
  const missing=structuredClone(original);
  missing.requests.shift();
  assert.throws(()=>checkFeatureBoundary(missing,manifest,['route','slots']),/路线数据/);
  const failed=structuredClone(original);
  failed.requests.push({path:'/error',status:404});
  assert.throws(()=>checkFeatureBoundary(failed,manifest,['route','slots']),/请求/);
});

test('budget uses p95 and rejects duplicated or incomplete samples',()=>{
  const spec={name:'check',actions:['route','slots'],samples:2};
  const a=sample(1);
  const b=sample(2);
  b.trace.segments=structuredClone(b.trace.segments);
  b.trace.segments[2].duration=80;
  const budgets=validateLimits({routeMs:70});
  const result=evaluateScenario(spec,[a,b],manifest,budgets);
  assert.equal(result.distributions.routeMs.p50,50);
  assert.equal(result.distributions.routeMs.p95,80);
  assert.equal(result.distributions.homeTransfer.p95,1900);
  assert.equal(result.passed,false);
  assert.equal(result.checks.find(item=>item.metric==='routeMs').passed,false);
  assert.equal(quantile([2,5,1,8],.5),2);
  assert.throws(()=>quantile([],.95),/分布/);
  assert.throws(()=>quantile([-1],.95),/分布/);
  assert.throws(()=>validateLimits({unknown:1}),/预算/);
  assert.throws(()=>evaluateScenario(spec,[a,a],manifest,budgets),/样本/);
  assert.throws(()=>evaluateScenario(spec,[a],manifest,budgets),/缺失/);
  const mixed={...b,browser:'other'};
  assert.throws(()=>evaluateScenario(spec,[a,mixed],manifest,budgets),/版本/);
});

test('matching build comparison requires same results and actual browser configurations',()=>{
  const spec={name:'check',actions:['route','slots'],samples:1};
  const evidence=sample();
  const result=evaluateScenario(spec,[evidence],manifest,validateLimits());
  const a={assets:{identity:'old',initialGzip:100,allScriptGzip:200},scenarios:[result]};
  const b={assets:{identity:'new',initialGzip:80,allScriptGzip:215},scenarios:[result]};
  const delta=compareBuilds(a,b,[evidence],[evidence]);
  assert.equal(delta.initialGzipDelta,-20);
  assert.equal(delta.allGzipDelta,15);
  assert.equal(delta.scenarios[0].deltas.routeMs,0);
  assert.throws(()=>compareBuilds(a,b,[evidence],[]),/数量/);
  assert.throws(()=>compareBuilds(a,{...b,scenarios:[{...result,browser:'different'}]},[evidence],[evidence]),/浏览器/);
  assert.throws(()=>compareBuilds(a,b,[evidence],[{...evidence,observed:{route:{status:'unreachable'}}}]),/业务结果/);
});
