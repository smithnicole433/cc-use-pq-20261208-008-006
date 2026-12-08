import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {examine} from '../observatory/examine.js';
import {inspectReport,reportText,verifyEvidence} from '../observatory/report.js';

let directory,report,filename;
const cases=[
  {name:'read-then-route',service:'care',actions:['route'],readMs:1800,prepareDelayMs:300,graphDelay:200},
  {name:'switch-to-slots',service:'care',actions:['slots'],interrupt:'route',prepareDelayMs:300,
    graphDelay:600,windowsDelay:120},
  {name:'weak-read-then-route',service:'care',actions:['route'],readMs:1500,prepareDelayMs:300,
    latency:150,throughput:800,cpu:2,graphDelay:150},
];
before(async()=>{
  directory=await fs.mkdtemp(path.join(os.tmpdir(),'guide-prepare-'));
  const result=await examine({scenarios:cases,budgets:{extraTransfer:8000},
    layouts:['lazy'],prepares:[false,true],output:directory});
  report=result.report;
  filename=path.join(result.directory,'report.json');
});
after(async()=>fs.rm(directory,{recursive:true,force:true}));

function samples(name) {
  return {
    off:report.evidence[0].samples.find(item=>item.name===name),
    on:report.evidence[1].samples.find(item=>item.name===name),
  };
}

function classified(sample) {
  return new Map(sample.trace.preparation.perResource.map(item=>[item.name,item]));
}

function scenario(name) {
  return report.comparison.scenarios.find(item=>item.name===name);
}

test('strategies compared under equal conditions keep business results and first-screen budget',async()=>{
  assert.equal(report.passed,true);
  assert.equal(report.results.length,2);
  const [direct,prepared]=report.results;
  assert.equal(direct.prepare,false);
  assert.equal(prepared.prepare,true);
  assert.equal(direct.assets.identity,prepared.assets.identity);
  assert.equal(direct.assets.initialGzip,prepared.assets.initialGzip);
  for(const result of report.results) {
    const home=result.scenarios.map(item=>item.checks.find(check=>check.metric==='homeTransfer'));
    assert.ok(home.every(check=>check.passed),'首屏传输预算应保持通过');
  }
  assert.ok(scenario('read-then-route').deltas.routeMs<-100,'准备应明显缩短首次功能等待');
  assert.deepEqual(await inspectReport(filename),report);
  const summary=reportText(report);
  assert.match(summary,/资源触发：主动准备/);
  assert.match(summary,/准备未使用/);
});

test('reading period prepares the likely feature and the first click reuses it',()=>{
  const {off,on}=samples('read-then-route');
  assert.deepEqual(on.observed,off.observed,'业务结果一致');
  const types=on.trace.prepareEvents.map(item=>item.type);
  assert.deepEqual(types,['prepare-begin','prepare-end']);
  const byName=classified(on);
  const manifest=report.evidence[1].manifest;
  assert.equal(byName.get(manifest.features.route).trigger,'prepare');
  assert.equal(byName.get(manifest.features.route).used,true);
  assert.equal(byName.get('data/graph').trigger,'prepare');
  assert.equal(byName.get('data/graph').used,true);
  assert.equal(on.trace.preparation.extraTransfer,0,'被使用的准备不产生额外传输');
  const graph=on.requests.filter(item=>item.path==='/data/graph');
  assert.equal(graph.length,1,'准备与点击复用同一份数据，不重复下载');
  assert.equal(graph[0].status,200);
  const routeMs=name=>report.results[name].scenarios
    .find(item=>item.spec.name==='read-then-route').distributions.routeMs.p95;
  assert.ok(routeMs(1)<routeMs(0)-100,'启用准备后首次功能等待显著下降');
  assert.ok(routeMs(0)>=150,'无准备时首次点击需等待脚本与数据');
  const summary=report.results[1].scenarios.find(item=>item.spec.name==='read-then-route').preparation;
  assert.equal(summary.prepared,2);
  assert.equal(summary.wasted,0);
  const direct=report.results[0].scenarios.find(item=>item.spec.name==='read-then-route').preparation;
  assert.equal(direct.prepared,0);
  assert.equal(direct.demand,2,'无准备运行由点击触发脚本与数据');
});

test('switching feature during preparation cancels in-flight work and bounds waste',()=>{
  const {off,on}=samples('switch-to-slots');
  assert.deepEqual(on.observed,off.observed,'业务结果一致');
  const types=on.trace.prepareEvents.map(item=>item.type);
  assert.deepEqual(types,['prepare-begin','prepare-cancel']);
  const manifest=report.evidence[1].manifest;
  const byName=classified(on);
  assert.equal(byName.get(manifest.features.route).trigger,'prepare');
  assert.equal(byName.get(manifest.features.route).used,false,'改选后路线脚本未被使用');
  assert.equal(byName.get(manifest.features.slots).trigger,'demand');
  assert.equal(byName.get('data/windows/care').trigger,'demand');
  const aborted=on.requests.filter(item=>item.path==='/data/graph'&&item.status==='aborted');
  assert.equal(aborted.length,1,'改选时立即中止在途路线数据');
  assert.ok(!on.requests.some(item=>item.path==='/data/graph'&&item.status===200),
    '被中止的路线数据不得重复下载');
  const extra=on.trace.preparation.extraTransfer;
  assert.ok(extra>1000,'未使用的准备计入额外传输');
  assert.ok(extra<=8000,'额外传输受预算约束');
  const summary=report.results[1].scenarios.find(item=>item.spec.name==='switch-to-slots').preparation;
  assert.ok(summary.wasted>=1,'改选后被中止的准备计入未使用');
  assert.ok(on.trace.preparation.wasted.includes(manifest.features.route));
  assert.equal(off.trace.preparation.extraTransfer,0);
  assert.ok(!off.requests.some(item=>item.path==='/data/graph'),'无准备运行没有路线请求');
  assert.deepEqual(off.trace.prepareEvents,[]);
});

test('stored preparation evidence is tamper-evident',()=>{
  const altered=structuredClone(report);
  altered.evidence[1].samples[0].trace.preparation.extraTransfer+=1;
  assert.throws(()=>verifyEvidence(altered),/准备分类/);
  const events=structuredClone(report);
  events.evidence[1].samples[0].trace.prepareEvents[0].t+=50;
  assert.throws(()=>verifyEvidence(events),/准备分类/);
  const dropped=structuredClone(report);
  dropped.results[1].scenarios[0].preparation.wasted--;
  assert.throws(()=>verifyEvidence(dropped),/预算汇总/);
});

test('weak network keeps feature requests away until home data is shown',()=>{
  const {off,on}=samples('weak-read-then-route');
  assert.deepEqual(on.observed,off.observed,'业务结果一致');
  assert.deepEqual(on.trace.prepareEvents,[],'弱网实测下准备策略保持关闭');
  assert.equal(on.trace.preparation.extraTransfer,0);
  const byName=classified(on);
  const manifest=report.evidence[1].manifest;
  assert.equal(byName.get(manifest.features.route).trigger,'demand');
  assert.equal(byName.get('data/graph').trigger,'demand');
  for(const sample of [off,on]) {
    const map=classified(sample);
    const early=sample.trace.resources.filter(item=>item.phase==='home'&&map.get(item.name)?.feature);
    assert.deepEqual(early,[],'首页数据未就绪前不得出现功能资源');
  }
  const routeMs=report.results[1].scenarios
    .find(item=>item.spec.name==='weak-read-then-route').distributions.routeMs.p95;
  assert.ok(routeMs>=200,'弱网下首次点击按实际工况等待');
});
