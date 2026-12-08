import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {checkManifest} from '../delivery/compiler.js';
import {gateBuild,compareBuilds} from './gate.js';
import {groupResources,layoutWindows,taskMetrics,classifyPreparation} from './trace.js';
import {scenarioList} from './scenarios.js';

export function reportText(report) {
  const lines=['便民导览发布性能验收',report.passed?'预算通过':'预算超限'];
  for(const result of report.results) {
    lines.push('',result.assets.layout+' '+(result.prepare?'准备启用':'无准备')+' '+result.assets.identity);
    for(const check of result.assetChecks) lines.push(textCheck(check));
    for(const item of result.scenarios) {
      lines.push(item.spec.name+' Chromium '+item.browser);
      for(const check of item.checks) lines.push(textCheck(check));
      const preparation=item.preparation;
      if(preparation&&(preparation.prepared||preparation.demand)) {
        lines.push('  资源触发：主动准备 '+preparation.prepared+' 项，点击触发 '+preparation.demand+
          ' 项，准备未使用 '+preparation.wasted+' 项（额外传输 '+preparation.extraTransfer+' 字节）');
      }
    }
  }
  if(report.comparison) {
    lines.push('','候选减基准，首屏 gzip '+report.comparison.initialGzipDelta+' 字节');
    for(const item of report.comparison.scenarios) {
      lines.push(item.name);
      for(const [metric,value] of Object.entries(item.deltas)) lines.push('  '+metric+' '+value.toFixed(3));
    }
  }
  return lines.join('\n')+'\n';
}

function textCheck(item) {
  return '  '+(item.passed?'PASS ':'FAIL ')+item.metric+' '+item.value.toFixed(3)+' / '+item.limit;
}

function same(left,right,description) {
  if(!isDeepStrictEqual(left,right)) throw new Error(description);
}

export function verifyEvidence(report) {
  if(report.schema!==1||!Array.isArray(report.evidence)||!Array.isArray(report.results)||
      report.results.length<1||report.results.length>2||report.evidence.length!==report.results.length) {
    throw new Error('报告格式无效');
  }
  const results=[];
  const variants=new Set();
  for(let index=0;index<report.results.length;index++) {
    const evidence=report.evidence[index];
    const manifest=checkManifest(evidence.manifest);
    const result=report.results[index];
    const variant=manifest.layout+'|'+(result.prepare===true);
    if(variants.has(variant)) throw new Error('重复构建变体');
    variants.add(variant);
    const specs=scenarioList(result.scenarios.map(item=>item.spec));
    for(const sample of evidence.samples) {
      const trace=sample.trace;
      for(const resource of trace.resources) {
        if(manifest.assets[resource.name]&&manifest.assets[resource.name].bytes!==resource.decoded) {
          throw new Error('报告资源体积不一致');
        }
        if(!Number.isFinite(resource.transferred)||resource.transferred<0) throw new Error('报告资源字节无效');
      }
      same(trace.groups,groupResources(trace.resources),'报告资源按阶段汇总不一致');
      same(trace.preparation,classifyPreparation(trace.resources,trace.prepareEvents??[],trace.marks,manifest),
        '报告准备分类不一致');
      same(trace.cls,layoutWindows(trace.rawShifts),'报告布局得分不一致');
      same(trace.blocking,taskMetrics(trace.rawTasks,trace.segments),'报告阻塞时间不一致');
    }
    const recalculated=gateBuild(manifest,specs,evidence.samples,result.budgets,result.prepare===true);
    same(result,recalculated,'报告预算汇总不一致');
    results.push(recalculated);
  }
  const comparison=results.length===2?compareBuilds(results[0],results[1],report.evidence[0].samples,report.evidence[1].samples):null;
  same(report.comparison,comparison,'报告比较结果不一致');
  same(report.passed,results.every(item=>item.passed),'报告最终状态不一致');
  return results;
}

export async function writeReport(directory,report) {
  verifyEvidence(report);
  await fs.mkdir(directory,{recursive:true});
  const scratch=await fs.mkdtemp(path.join(directory,'.guide-report-'));
  const final=path.join(directory,randomUUID());
  try {
    await fs.writeFile(path.join(scratch,'report.json'),JSON.stringify(report,null,2)+'\n');
    await fs.writeFile(path.join(scratch,'summary.txt'),reportText(report));
    await fs.rename(scratch,final);
    return final;
  } finally {
    await fs.rm(scratch,{recursive:true,force:true});
  }
}

export async function inspectReport(filename) {
  const report=JSON.parse(await fs.readFile(filename,'utf8'));
  verifyEvidence(report);
  return report;
}
