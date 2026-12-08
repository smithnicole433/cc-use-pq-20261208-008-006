import path from 'node:path';
import os from 'node:os';
import {promises as fs} from 'node:fs';
import {compileGuide} from '../delivery/compiler.js';
import {scenarioList} from './scenarios.js';
import {startChromium,examinePage} from './browser.js';
import {gateBuild,validateLimits,compareBuilds} from './gate.js';
import {writeReport} from './report.js';

export async function examine({scenarios,budgets,layouts=['eager','lazy'],prepares=[true],output}) {
  const specs=scenarioList(scenarios);
  budgets=validateLimits(budgets);
  if(!Array.isArray(layouts)||!layouts.length||layouts.length>2||
      new Set(layouts).size!==layouts.length||layouts.some(item=>!['eager','lazy'].includes(item))) {
    throw new Error('构建模式列表无效');
  }
  if(!Array.isArray(prepares)||!prepares.length||prepares.length>2||
      new Set(prepares).size!==prepares.length||prepares.some(item=>typeof item!=='boolean')) {
    throw new Error('准备策略列表无效');
  }
  const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'guide-exam-'));
  let browser;
  try {
    const runs=[];
    for(const layout of layouts) {
      for(const prepare of prepares) {
        const directory=path.join(scratch,layout+(prepare?'-prepare':'-direct'));
        runs.push({directory,layout,prepare,manifest:await compileGuide(directory,layout),samples:[]});
      }
    }
    browser=await startChromium();
    for(const spec of specs) {
      for(let number=1;number<=spec.samples;number++) {
        for(const run of runs) {
          run.samples.push(await examinePage(browser,run,spec,number));
        }
      }
    }
    const results=runs.map(run=>gateBuild(run.manifest,specs,run.samples,budgets,run.prepare));
    const report={
      schema:1,createdAt:new Date().toISOString(),results,
      evidence:runs.map(run=>({manifest:run.manifest,samples:run.samples})),
      comparison:results.length===2?compareBuilds(results[0],results[1],runs[0].samples,runs[1].samples):null,
      passed:results.every(item=>item.passed),
    };
    const directory=await writeReport(output,report);
    return {report,directory};
  } finally {
    try {
      if(browser) await browser.close();
    } finally {
      await fs.rm(scratch,{recursive:true,force:true});
    }
  }
}
