import {make,button,field,select,marker,serviceHeader} from '../dom.js';
import {entrances,timeLabel} from '../../domain/community.js';
import {makeNetwork,eligibleJourney,groupSteps,edgeLabels} from '../../domain/journey.js';

function drawMap(container,network,route) {
  container.replaceChildren();
  const floors=[...new Set(route.nodes.map(node=>node.floor))];
  for (const floor of floors) {
    const frame=make('div','',{class:'floor-map','data-floor':floor,role:'img',
      'aria-label':floor===0?'室外示意图':floor+'层示意图'});
    const title=make('strong',floor===0?'室外':floor+'F',{class:'floor-title'});
    frame.append(title);
    for (const node of network.nodes.values()) {
      if (node.floor!==floor) continue;
      const active=route.nodes.some(item=>item.id===node.id);
      const pin=make('span',node.label,{class:active?'pin active':'pin','data-node':node.id});
      pin.style.left=node.x+'%';
      pin.style.top=node.y+'%';
      frame.append(pin);
    }
    container.append(frame);
  }
}

function presentRoute(result,map,output,network) {
  output.replaceChildren();
  map.replaceChildren();
  output.dataset.routeStatus=result.status;
  output.dataset.service=result.service;
  if (result.status!=='reachable') {
    output.dataset.seconds='';
    delete output.dataset.path;
    output.append(make('p',result.status==='inaccessible'?'该服务没有无台阶入口。':'当前条件没有可行路线。',{role:'status'}));
    return;
  }
  output.dataset.seconds=String(result.seconds);
  output.dataset.path=result.nodes.map(point=>point.id).join(',');
  const minutes=Math.max(1,Math.ceil(result.seconds/60));
  output.append(make('h3','预计步行 '+minutes+' 分钟'));
  const arrival=Math.floor(result.arrival/60);
  output.append(make('p','预计抵达 '+timeLabel(Math.min(1439,arrival))+
    (result.serviceOpen?' · 届时开放':result.waitMinutes!==null?' · 距开放约 '+result.waitMinutes+' 分钟':' · 届时关闭')));
  const list=make('ol','',{class:'directions'});
  for (const group of groupSteps(result)) {
    list.append(make('li',edgeLabels[group.kind]+' · '+group.stops.join(' → ')+'（'+group.seconds+'秒'+(group.waitSeconds?'，等待 '+group.waitSeconds+' 秒':'')+'）',
      {'data-kind':group.kind}));
  }
  if (!result.steps.length) list.append(make('li','已到达服务点'));
  output.append(list);
  drawMap(map,network,result);
}

export function mountWayfinding(container,{service,criteria,graph,onCalculated}) {
  const network=makeNetwork(graph);
  const root=make('section','',{class:'feature route-feature','data-feature':'route'});
  root.append(serviceHeader(service));
  const form=make('form','',{class:'inline-form'});
  const origin=select(entrances,'origin','gate');
  const mode=select([{value:'walk',label:'步行'},{value:'stepfree',label:'无台阶'}],'mode','walk');
  const submit=button('规划路线','calculate-route');
  form.append(field('出发入口',origin),field('出行模式',mode),submit);
  const output=make('div','',{id:'route-result','aria-live':'polite'});
  const map=make('div','',{id:'route-map',class:'map-stack'});
  root.append(form,output,map);
  function calculate() {
    marker('route-calc-begin');
    const result=eligibleJourney(network,service,{...criteria,from:origin.value,mode:mode.value});
    presentRoute(result,map,output,network);
    onCalculated(result);
    marker('route-calc-end');
  }
  submit.addEventListener('click',calculate);
  form.addEventListener('submit',event=>{event.preventDefault();calculate();});
  container.replaceChildren(root);
  calculate();
}
