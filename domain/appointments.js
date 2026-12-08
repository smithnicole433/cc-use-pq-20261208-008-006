import {pointInDay,timeLabel} from './community.js';

export function verifyWindows(windows,services) {
  if (!Array.isArray(windows)) throw new Error('缺少时段');
  const byId=new Map(services.map(service=>[service.id,service]));
  const ids=new Set();
  for (const item of windows) {
    const service=byId.get(item.service);
    if (!service||typeof item.id!=='string'||ids.has(item.id)||
        !Number.isInteger(item.start)||!Number.isInteger(item.end)||
        item.start<service.opens||item.end>service.closes||item.start>=item.end||
        !Number.isSafeInteger(item.capacity)||item.capacity<1||
        !Number.isSafeInteger(item.remaining)||item.remaining<0||item.remaining>item.capacity||
        !Array.isArray(item.days)||!item.days.length||
        item.days.some(day=>!service.days.includes(day))) {
      throw new Error('服务时段无效');
    }
    ids.add(item.id);
  }
  return windows;
}

export function availableWindows(windows,service,criteria) {
  pointInDay(criteria.day,criteria.minutes);
  const lead=criteria.travelSeconds??0;
  const group=criteria.people??1;
  if (!Number.isFinite(lead)||lead<0||!Number.isInteger(group)||group<1||group>12) {
    throw new Error('出行人数或路程无效');
  }
  const arrival=criteria.minutes*60+Math.ceil(lead);
  return windows.filter(item=>item.service===service.id&&item.days.includes(criteria.day))
    .sort((a,b)=>a.start-b.start||a.id.localeCompare(b.id))
    .map(item=>{
      const expired=arrival>=item.end*60;
      const late=arrival>item.start*60;
      const enough=item.remaining>=group;
      const available=!expired&&enough;
      return {
        id:item.id,
        label:item.label,
        start:item.start,
        end:item.end,
        period:timeLabel(item.start)+'–'+timeLabel(item.end),
        remaining:item.remaining,
        available,
        reason:expired?'已错过':!enough?'余量不足':late?'可直接前往':'可选择',
        waitSeconds:available?Math.max(0,item.start*60-arrival):null,
      };
    });
}

export function chooseWindow(items,id) {
  const chosen=items.find(item=>item.id===id);
  if (!chosen||!chosen.available) throw new Error('所选时段当前不可办理');
  return chosen;
}

export function groupByPart(windows) {
  const groups={上午:[],下午:[],其他:[]};
  for (const item of windows) {
    const key=item.start<720?'上午':item.start<1080?'下午':'其他';
    groups[key].push(item);
  }
  return Object.entries(groups).filter(([,items])=>items.length).map(([label,items])=>({label,items}));
}

export function nextWindow(items) {
  return items.find(item=>item.available)??null;
}
