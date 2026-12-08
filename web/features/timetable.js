import {make,button,field,marker,serviceHeader} from '../dom.js';
import {availableWindows,chooseWindow,groupByPart,nextWindow} from '../../domain/appointments.js';

function renderList(parent,items,chosen) {
  parent.replaceChildren();
  for (const group of groupByPart(items)) {
    const section=make('section','',{class:'period'});
    section.append(make('h3',group.label));
    for (const item of group.items) {
      const row=make('div','',{class:'slot','data-slot':item.id,'data-available':item.available});
      const body=make('div');
      body.append(make('strong',item.label),make('p',item.period+' · 余量 '+item.remaining+' · '+item.reason));
      const control=button(chosen===item.id?'已选':'选择',undefined,{'data-choose':item.id,'aria-pressed':chosen===item.id});
      control.disabled=!item.available;
      row.append(body,control);
      section.append(row);
    }
    parent.append(section);
  }
  if (!items.length) parent.append(make('p','当天没有预约时段。'));
}

export function mountTimetable(container,{service,criteria,windows,travelSeconds}) {
  const root=make('section','',{class:'feature timetable-feature','data-feature':'slots'});
  root.append(serviceHeader(service));
  const people=make('input','',{type:'number',id:'people',min:1,max:12,value:1});
  const controls=make('div','',{class:'inline-form'});
  controls.append(field('人数',people),button('查看可办理时段','refresh-slots'));
  const list=make('div','',{id:'slots','aria-live':'polite'});
  const result=make('div','',{id:'slot-result',role:'status'});
  const info=make('p',travelSeconds===null?'尚未规划路线':('按已规划路程 '+Math.ceil(travelSeconds/60)+' 分钟估算到达'));
  root.append(info,controls,result,list);
  let chosen=null;
  let items=[];
  function refresh() {
    marker('slots-update-begin');
    try {
      items=availableWindows(windows,service,{...criteria,people:Number(people.value),travelSeconds:travelSeconds??0});
      if (!items.some(item=>item.id===chosen&&item.available)) chosen=null;
      result.textContent=nextWindow(items)?'最近可办理：'+nextWindow(items).period:'当前没有可办理时段';
      result.dataset.selected=chosen??'';
      renderList(list,items,chosen);
    } catch (error) {
      result.textContent=error.message;
      result.dataset.selected='';
      list.replaceChildren();
      items=[];
      chosen=null;
    }
    marker('slots-update-end');
  }
  controls.querySelector('button').addEventListener('click',refresh);
  list.addEventListener('click',event=>{
    const id=event.target.closest('[data-choose]')?.dataset.choose;
    if (!id) return;
    try {
      const item=chooseWindow(items,id);
      chosen=item.id;
      result.textContent='已选择 '+item.label+' '+item.period+'（仅供出行参考）';
      result.dataset.selected=id;
      renderList(list,items,chosen);
    } catch(error) {
      result.textContent=error.message;
      result.dataset.selected='';
    }
  });
  container.replaceChildren(root);
  refresh();
}
