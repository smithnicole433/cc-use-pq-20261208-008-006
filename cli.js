import {parseArgs} from 'node:util';
import {promises as fs} from 'node:fs';
import {compileGuide,assetBudget} from './delivery/compiler.js';
import {openGuide} from './delivery/http.js';
import {examine} from './observatory/examine.js';
import {defaultScenarios} from './observatory/scenarios.js';
import {inspectReport,reportText} from './observatory/report.js';

const {positionals,values}=parseArgs({allowPositionals:true,options:{
  layout:{type:'string'},output:{type:'string'},config:{type:'string'},
  directory:{type:'string'},report:{type:'string'},prepare:{type:'string'},
}});

async function main() {
  if(positionals.length!==1) throw new Error('请指定 compile、serve、examine 或 inspect');
  const [command]=positionals;
  if(command==='compile') {
    const layout=values.layout??'lazy';
    const manifest=await compileGuide(values.output??'dist/'+layout,layout);
    console.log(JSON.stringify(assetBudget(manifest),null,2));
  } else if(command==='serve') {
    const config=values.config?JSON.parse(await fs.readFile(values.config,'utf8')):{};
    const server=await openGuide(values.directory??'dist/lazy',config.server);
    console.log(server.url);
    process.once('SIGINT',()=>server.stop());
    process.once('SIGTERM',()=>server.stop());
  } else if(command==='examine') {
    const config=values.config?JSON.parse(await fs.readFile(values.config,'utf8')):{};
    let prepares=config.prepares;
    if(values.prepare!==undefined) {
      if(values.prepare==='compare') prepares=[false,true];
      else if(values.prepare==='off') prepares=[false];
      else if(values.prepare==='on') prepares=[true];
      else throw new Error('未知准备策略 '+values.prepare);
    }
    const result=await examine({scenarios:config.scenarios??defaultScenarios,budgets:config.budgets,
      layouts:values.layout?[values.layout]:undefined,prepares,output:values.output??'results'});
    console.log(reportText(result.report));
    console.log(result.directory);
    if(!result.report.passed) process.exitCode=2;
  } else if(command==='inspect') {
    const report=await inspectReport(values.report);
    console.log(reportText(report));
    if(!report.passed) process.exitCode=2;
  } else throw new Error('未知命令 '+command);
}
main().catch(error=>{
  console.error(error.stack??error.message);
  process.exitCode=1;
});
