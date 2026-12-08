import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {examine} from '../observatory/examine.js';
import {verifyEvidence,inspectReport,reportText} from '../observatory/report.js';
import {compileGuide} from '../delivery/compiler.js';
import {openGuide} from '../delivery/http.js';
import {startChromium,examinePage} from '../observatory/browser.js';
import {scenario} from '../observatory/scenarios.js';

let directory,report,filename;
const cases=[
  {name:'route-and-slot',service:'care',actions:['route','slots'],mode:'stepfree',people:2},
  {name:'meal-only',service:'canteen',actions:['slots'],minutes:620,people:12,width:390,height:844,textScale:1.4},
  {name:'blocked-route',service:'care',actions:['route'],closedEdges:['edge-8'],mode:'stepfree',graphDelay:90},
];
before(async()=>{
  directory=await fs.mkdtemp(path.join(os.tmpdir(),'guide-browser-'));
  const result=await examine({scenarios:cases,output:directory});
  report=result.report;
  filename=path.join(result.directory,'report.json');
});
after(async()=>fs.rm(directory,{recursive:true,force:true}));

test('real Chromium verifies feature-specific loading, route success and blocked lift',()=>{
  assert.equal(report.results.length,2);
  assert.deepEqual(report.results.map(item=>item.assets.layout),['eager','lazy']);
  assert.ok(report.comparison.initialGzipDelta<0);
  const [whole,split]=report.evidence;
  assert.equal(whole.samples.length,3);
  assert.equal(split.samples.length,3);
  const [normal,meal,blocked]=split.samples;
  assert.equal(normal.observed.route.status,'reachable');
  assert.ok(normal.observed.route.path.includes('lift2'));
  assert.ok(!normal.observed.route.path.includes('stairs2'));
  assert.equal(normal.observed.slots.selected,'care-am');
  assert.ok(normal.trace.groups.route.scriptNames.includes(split.manifest.features.route));
  assert.ok(normal.trace.groups.slots.scriptNames.includes(split.manifest.features.slots));
  assert.ok(!normal.trace.groups.home.scriptNames.includes(split.manifest.features.route));
  assert.equal(meal.observed.route,null);
  assert.equal(meal.observed.slots.selected,null);
  assert.equal(meal.trace.groups.route.dataBytes,0);
  assert.ok(!meal.trace.resources.some(item=>item.name===split.manifest.features.route));
  assert.equal(meal.views.home.width,390);
  assert.ok(Math.abs(meal.views.home.textSize-22.4)<.05);
  assert.equal(blocked.observed.route.status,'unreachable');
  assert.deepEqual(blocked.observed.route.path,[]);
  assert.equal(blocked.observed.slots,null);
  assert.ok(!blocked.trace.resources.some(item=>item.name===split.manifest.features.slots));
  assert.ok(blocked.trace.segments.find(item=>item.phase==='route').duration>=80);
  for(const [index,sample] of split.samples.entries()) {
    assert.deepEqual(sample.observed,whole.samples[index].observed);
    assert.equal(sample.identity,split.manifest.identity);
    assert.ok(sample.trace.navigationBytes>0);
    assert.ok(sample.trace.groups.home.dataBytes>0);
    assert.ok(Number.isFinite(sample.trace.cls));
    assert.ok(sample.trace.paints.some(item=>item.name==='first-contentful-paint'));
    assert.ok(sample.requests.every(item=>[200,204].includes(item.status)));
  }
});

test('stored report retains complete data and detects inconsistent figures',async()=>{
  assert.deepEqual(await inspectReport(filename),report);
  assert.deepEqual(verifyEvidence(report),report.results);
  const summary=reportText(report);
  assert.match(summary,/便民导览发布性能验收/);
  assert.match(summary,/候选减基准/);
  const altered=structuredClone(report);
  altered.passed=!altered.passed;
  assert.throws(()=>verifyEvidence(altered),/最终状态/);
  const resource=structuredClone(report);
  resource.evidence[0].samples[0].trace.groups.home.transferred++;
  assert.throws(()=>verifyEvidence(resource),/资源按阶段/);
  const shift=structuredClone(report);
  shift.evidence[0].samples[0].trace.cls+=.1;
  assert.throws(()=>verifyEvidence(shift),/布局/);
  const blocking=structuredClone(report);
  blocking.evidence[0].samples[0].trace.blocking.home.blocking++;
  assert.throws(()=>verifyEvidence(blocking),/阻塞/);
  const missing=structuredClone(report);
  missing.evidence[1].samples.pop();
  assert.throws(()=>verifyEvidence(missing),/缺失/);
  const comparison=structuredClone(report);
  comparison.comparison.initialGzipDelta++;
  assert.throws(()=>verifyEvidence(comparison),/比较结果/);
  assert.ok((await fs.readdir(directory)).every(name=>!name.startsWith('.guide-report-')));
});

test('actual resident can change filters and choose a new service, route mode, and timeslot',async()=>{
  const build=path.join(directory,'manual');
  await compileGuide(build);
  const server=await openGuide(build);
  const browser=await startChromium();
  try {
    const page=await browser.newPage({viewport:{width:1100,height:800}});
    await page.goto(server.url);
    await page.waitForFunction(()=>document.body.dataset.ready==='true');
    await page.locator('#day').selectOption('7');
    await page.locator('#open-only').check();
    await page.locator('#category').selectOption('照料');
    await page.locator('#search').click();
    assert.equal(await page.locator('#facility-count').getAttribute('data-total'),'0');
    await page.locator('#day').selectOption('1');
    await page.locator('#category').selectOption('休闲');
    await page.locator('#accessible-only').check();
    await page.locator('#search').click();
    assert.equal(await page.locator('[data-facility]').count(),1);
    assert.equal(await page.locator('[data-facility]').getAttribute('data-facility'),'garden');
    await page.locator('#accessible-only').uncheck();
    await page.locator('#search').click();
    await page.locator('[data-service="terrace"]').click();
    await page.locator('#route-view').click();
    await page.waitForFunction(()=>document.querySelector('#feature-panel').dataset.ready==='true');
    assert.equal(await page.locator('#route-result').getAttribute('data-route-status'),'reachable');
    await page.locator('#mode').selectOption('stepfree');
    await page.locator('#calculate-route').click();
    assert.equal(await page.locator('#route-result').getAttribute('data-route-status'),'inaccessible');
    assert.equal(await page.locator('#route-result').getAttribute('data-path'),null);
    assert.equal(await page.locator('[data-floor]').count(),0);
    await page.locator('#close-view').click();
    assert.equal(await page.locator('#feature-panel').isVisible(),false);
    await page.locator('#category').selectOption('餐饮');
    await page.locator('#clock').fill('10:20');
    await page.locator('#search').click();
    await page.locator('[data-service="canteen"]').click();
    await page.locator('#slots-view').click();
    await page.waitForFunction(()=>document.querySelector('#feature-panel').dataset.ready==='true'&&document.querySelector('#slots'));
    await page.locator('[data-choose="lunch-a"]').click();
    assert.equal(await page.locator('#slot-result').getAttribute('data-selected'),'lunch-a');
    await page.locator('#people').fill('12');
    await page.locator('#refresh-slots').click();
    assert.equal(await page.locator('#slot-result').getAttribute('data-selected'),'');
    assert.equal(await page.locator('[data-choose="lunch-a"]').isDisabled(),true);
    await page.close();
  } finally {
    await browser.close();
    await server.stop();
  }
});

test('slow route and slot response affects independent stages and preserves correct result',async()=>{
  const root=path.join(directory,'delayed');
  const manifest=await compileGuide(root);
  const spec=scenario({name:'slow',actions:['route','slots'],service:'care',graphDelay:160,windowsDelay:130});
  const browser=await startChromium();
  try {
    const result=await examinePage(browser,{directory:root,prepare:true},spec,1);
    assert.equal(result.identity,manifest.identity);
    assert.equal(result.observed.route.status,'reachable');
    assert.equal(result.observed.slots.selected,'care-am');
    assert.ok(result.trace.segments.find(item=>item.phase==='route').duration>=150);
    assert.ok(result.trace.segments.find(item=>item.phase==='slots').duration>=120);
    assert.ok(result.requests.find(item=>item.path==='/data/graph').elapsed>=150);
    assert.ok(result.requests.find(item=>item.path==='/data/windows/care').elapsed>=120);
    assert.ok(result.trace.groups.route.dataBytes>0);
    assert.ok(result.trace.groups.slots.dataBytes>0);
  } finally {
    await browser.close();
  }
});
