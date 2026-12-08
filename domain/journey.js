import {pointInDay,isOpen} from './community.js';

const allowedKinds=['walk','ramp','lift','stairs'];
export const edgeLabels={walk:'步行',ramp:'坡道',lift:'乘电梯',stairs:'走楼梯'};

export function makeNetwork(graph) {
  if (!graph||!Array.isArray(graph.nodes)||!Array.isArray(graph.edges)||typeof graph.version!=='string') {
    throw new Error('缺少路线图');
  }
  const nodes=new Map();
  const adjacency=new Map();
  for (const node of graph.nodes) {
    if (!node||typeof node.id!=='string'||!node.id||nodes.has(node.id)||
        !Number.isInteger(node.floor)||!Number.isFinite(node.x)||!Number.isFinite(node.y)||
        node.x<0||node.x>100||node.y<0||node.y>100||typeof node.label!=='string') {
      throw new Error('路线节点无效');
    }
    nodes.set(node.id,{...node});
    adjacency.set(node.id,[]);
  }
  const ids=new Set();
  for (const edge of graph.edges) {
    if (!edge||typeof edge.id!=='string'||ids.has(edge.id)||!nodes.has(edge.from)||!nodes.has(edge.to)||
        edge.from===edge.to||!Number.isFinite(edge.seconds)||edge.seconds<=0||
        !allowedKinds.includes(edge.kind)||!Number.isInteger(edge.opens)||!Number.isInteger(edge.closes)||
        edge.opens<0||edge.closes>1440||edge.opens>=edge.closes) {
      throw new Error('路线通道无效');
    }
    ids.add(edge.id);
    adjacency.get(edge.from).push({...edge});
    adjacency.get(edge.to).push({...edge,from:edge.to,to:edge.from});
  }
  for (const edges of adjacency.values()) edges.sort((a,b)=>a.id.localeCompare(b.id));
  return {version:graph.version,nodes,adjacency};
}

function traversal(edge,mode,arrival) {
  if (mode==='stepfree'&&edge.kind==='stairs') return null;
  const depart=Math.max(arrival,edge.opens*60);
  const finished=depart+edge.seconds;
  return finished<=edge.closes*60?{finished,waitSeconds:depart-arrival}:null;
}

function chooseNext(remaining,distances) {
  let best=null;
  for (const id of remaining) {
    if (best===null||distances.get(id)<distances.get(best)||
        (distances.get(id)===distances.get(best)&&id<best)) best=id;
  }
  return best;
}

export function findJourney(network,from,to,departure,mode='walk') {
  if (!['walk','stepfree'].includes(mode)) throw new Error('未知出行方式');
  if (!network.nodes.has(from)||!network.nodes.has(to)) throw new Error('未知路线起终点');
  if (!Number.isFinite(departure)||departure<0||departure>86399) throw new Error('无效出发时间');
  const remaining=new Set(network.nodes.keys());
  const distance=new Map([...remaining].map(id=>[id,Infinity]));
  const predecessor=new Map();
  distance.set(from,departure);
  while (remaining.size) {
    const current=chooseNext(remaining,distance);
    const reached=distance.get(current);
    if (!Number.isFinite(reached)) break;
    remaining.delete(current);
    if (current===to) break;
    for (const edge of network.adjacency.get(current)) {
      if (!remaining.has(edge.to)) continue;
      const transit=traversal(edge,mode,reached);
      if (!transit) continue;
      const next=transit.finished;
      if (next<distance.get(edge.to)) {
        distance.set(edge.to,next);
        predecessor.set(edge.to,{...edge,waitSeconds:transit.waitSeconds});
      }
    }
  }
  if (!Number.isFinite(distance.get(to))) {
    return {status:'unreachable',mode,graphVersion:network.version,from,to,steps:[],seconds:null};
  }
  const edges=[];
  let cursor=to;
  while (cursor!==from) {
    const edge=predecessor.get(cursor);
    if (!edge) throw new Error('路线前序不完整');
    edges.unshift(edge);
    cursor=edge.from;
  }
  const route=[from,...edges.map(edge=>edge.to)];
  return {
    status:'reachable',
    mode,
    graphVersion:network.version,
    from,to,
    seconds:distance.get(to)-departure,
    arrival:distance.get(to),
    nodes:route.map(id=>network.nodes.get(id)),
    steps:edges.map(edge=>({
      id:edge.id,
      from:edge.from,
      to:edge.to,
      label:network.nodes.get(edge.to).label,
      floor:network.nodes.get(edge.to).floor,
      kind:edge.kind,
      seconds:edge.seconds,
      waitSeconds:edge.waitSeconds,
    })),
  };
}

export function eligibleJourney(network,service,criteria) {
  pointInDay(criteria.day,criteria.minutes);
  const mode=criteria.mode??'walk';
  if (mode==='stepfree'&&!service.accessible) {
    return {status:'inaccessible',mode,service:service.id,steps:[],seconds:null};
  }
  const route=findJourney(network,criteria.from,service.room,criteria.minutes*60,mode);
  if (route.status!=='reachable') return {...route,service:service.id};
  const arrivalMinute=Math.floor(route.arrival/60);
  const open=isOpen(service,criteria.day,Math.min(1439,arrivalMinute));
  return {
    ...route,
    service:service.id,
    serviceOpen:open&&route.arrival<service.closes*60,
    waitMinutes:service.days.includes(criteria.day)&&arrivalMinute<service.opens
      ? service.opens-arrivalMinute:null,
  };
}

export function groupSteps(route) {
  if (route.status!=='reachable') return [];
  const groups=[];
  for (const step of route.steps) {
    let group=groups.at(-1);
    if (!group||group.kind!==step.kind||group.floor!==step.floor) {
      group={kind:step.kind,floor:step.floor,seconds:0,waitSeconds:0,stops:[]};
      groups.push(group);
    }
    group.seconds+=step.seconds;
    group.waitSeconds+=step.waitSeconds;
    group.stops.push(step.label);
  }
  return groups;
}
