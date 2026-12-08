const facilities = [
  {id: 'canteen', title: '社区食堂', category: '餐饮', room: 'meal', days: [1,2,3,4,5,6,7], opens: 450, closes: 780, accessible: true, description: '提供早餐、午餐及休息座位。'},
  {id: 'care', title: '日间照料', category: '照料', room: 'care', days: [1,2,3,4,5], opens: 540, closes: 1020, accessible: true, description: '提供日间照料咨询和康复活动。'},
  {id: 'help', title: '便民咨询', category: '办事', room: 'desk', days: [1,2,3,4,5], opens: 510, closes: 1020, accessible: true, description: '居民可查询社区公共服务。'},
  {id: 'garden', title: '口袋公园', category: '休闲', room: 'garden', days: [1,2,3,4,5,6,7], opens: 360, closes: 1200, accessible: true, description: '设有步行道和休闲廊椅。'},
  {id: 'exercise', title: '康复活动室', category: '照料', room: 'therapy', days: [1,2,3,4,5], opens: 600, closes: 960, accessible: true, description: '提供定时开展的康复活动。'},
  {id: 'parking', title: '便民停车场', category: '出行', room: 'parking', days: [1,2,3,4,5,6,7], opens: 420, closes: 1320, accessible: true, description: '提供社区公共停车位导引。'},
  {id: 'terrace', title: '步行观景台', category: '休闲', room: 'terrace', days: [1,2,3,4,5,6,7], opens: 480, closes: 1080, accessible: false, description: '经台阶步行到达的休闲区。'},
];

const places = [
  ['gate','南门',0,40,85], ['north','北门',0,40,5],
  ['lobby','服务中心入口',1,42,65], ['hall','一楼大厅',1,45,46],
  ['meal','食堂',1,18,47], ['desk','咨询台',1,67,47],
  ['lift1','一楼电梯',1,45,25], ['lift2','二楼电梯',2,45,25],
  ['stairs1','一楼楼梯',1,78,30], ['stairs2','二楼楼梯',2,78,30],
  ['upper','二楼走廊',2,45,48], ['care','照料中心',2,18,48],
  ['therapy','康复活动室',2,74,48], ['garden','公园',0,16,29],
  ['parking','停车场',0,82,74], ['terrace','观景台',1,12,13],
  ['ramp','无障碍坡道',0,24,66], ['cross','街巷交汇处',0,72,64],
].map(([id,label,floor,x,y])=>({id,label,floor,x,y}));

const links = [
  ['gate','lobby',42,'walk'], ['gate','ramp',29,'ramp'],
  ['ramp','lobby',24,'ramp'], ['lobby','hall',18,'walk'],
  ['hall','meal',24,'walk'], ['hall','desk',20,'walk'],
  ['hall','lift1',15,'walk'], ['lift1','lift2',35,'lift'],
  ['hall','stairs1',29,'walk'], ['stairs1','stairs2',14,'stairs'],
  ['lift2','upper',16,'walk'], ['stairs2','upper',24,'walk'],
  ['upper','care',19,'walk'], ['upper','therapy',28,'walk'],
  ['north','garden',30,'walk'], ['garden','gate',55,'walk'],
  ['north','cross',46,'walk'], ['cross','parking',18,'walk'],
  ['cross','lobby',22,'walk'], ['parking','gate',46,'walk'],
  ['garden','terrace',18,'stairs'], ['terrace','meal',34,'stairs'],
].map(([from,to,seconds,kind],index)=>({
  id:'edge-'+(index+1),from,to,seconds,kind,opens:360,closes:1320,
}));

export const categories = ['餐饮','照料','办事','休闲','出行'];
export const entrances = [
  {id:'gate',label:'南门'}, {id:'north',label:'北门'}, {id:'parking',label:'停车场'},
];

export const windows = [
  {id:'breakfast',service:'canteen',label:'早餐',start:450,end:540,capacity:24,remaining:12,days:[1,2,3,4,5,6,7]},
  {id:'lunch-a',service:'canteen',label:'午餐早场',start:660,end:690,capacity:32,remaining:9,days:[1,2,3,4,5,6,7]},
  {id:'lunch-b',service:'canteen',label:'午餐后场',start:690,end:750,capacity:32,remaining:0,days:[1,2,3,4,5,6,7]},
  {id:'care-am',service:'care',label:'照料咨询上午',start:570,end:630,capacity:8,remaining:3,days:[1,2,3,4,5]},
  {id:'care-pm',service:'care',label:'照料咨询下午',start:840,end:900,capacity:8,remaining:4,days:[1,2,3,4,5]},
  {id:'desk-am',service:'help',label:'综合咨询',start:540,end:660,capacity:10,remaining:7,days:[1,2,3,4,5]},
  {id:'therapy-am',service:'exercise',label:'康复早场',start:600,end:660,capacity:6,remaining:0,days:[1,2,3,4,5]},
  {id:'therapy-pm',service:'exercise',label:'康复晚场',start:840,end:900,capacity:6,remaining:4,days:[1,2,3,4,5]},
];

export function timeLabel(minutes) {
  return String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0');
}

export function pointInDay(day, minutes) {
  if (!Number.isInteger(day)||day<1||day>7||!Number.isInteger(minutes)||minutes<0||minutes>1439) {
    throw new RangeError('日期或时间无效');
  }
  return {day, minutes};
}

export function isOpen(service, day, minute) {
  pointInDay(day,minute);
  return service.days.includes(day)&&service.opens<=minute&&minute<service.closes;
}

export function createCommunity({extra=0, closedEdges=[]}={}) {
  if (!Number.isSafeInteger(extra)||extra<0||extra>5000) throw new RangeError('规模无效');
  const services=structuredClone(facilities);
  for (let i=0;i<extra;i++) {
    const base=facilities[i%facilities.length];
    services.push({...structuredClone(base),id:'extra-'+(i+1),title:base.title+' '+(i+1)});
  }
  const blocked=new Set(closedEdges);
  for (const id of blocked) {
    if (!links.some(edge=>edge.id===id)) throw new Error('未知通道 '+id);
  }
  const graph={
    version:'demo-1:'+Array.from(blocked).sort().join(','),
    nodes:structuredClone(places),
    edges:structuredClone(links).filter(edge=>!blocked.has(edge.id)),
  };
  return {
    version:'community-1',
    services,
    graph,
    windows:structuredClone(windows),
  };
}

export function summarizeService(service) {
  return {
    id:service.id,
    title:service.title,
    category:service.category,
    room:service.room,
    days:[...service.days],
    opens:service.opens,
    closes:service.closes,
    accessible:service.accessible,
    description:service.description,
  };
}

export function listServices(services,criteria) {
  const {day,minutes}=pointInDay(criteria.day,criteria.minutes);
  const category=criteria.category??'';
  if (category&&!categories.includes(category)) throw new Error('未知类别');
  const text=String(criteria.text??'').trim().toLocaleLowerCase();
  return services.filter(service=>
    (!category||service.category===category)&&
    (!criteria.openOnly||isOpen(service,day,minutes))&&
    (!criteria.accessibleOnly||service.accessible)&&
    (!text||(service.title+' '+service.category+' '+service.description).toLocaleLowerCase().includes(text))
  );
}

export function parseClock(value) {
  if (!/^\d{2}:\d{2}$/.test(value)) throw new Error('无效时刻');
  const [hour,minute]=value.split(':').map(Number);
  if (hour>23||minute>59) throw new Error('无效时刻');
  return hour*60+minute;
}
