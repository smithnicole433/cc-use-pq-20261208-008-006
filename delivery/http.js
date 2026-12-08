import {createServer} from 'node:http';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {gzipSync,brotliCompressSync} from 'node:zlib';
import {setTimeout as sleep} from 'node:timers/promises';
import {createCommunity,summarizeService} from '../domain/community.js';
import {verifyWindows} from '../domain/appointments.js';
import {loadGuide} from './compiler.js';

const mime={script:'text/javascript; charset=utf-8',style:'text/css; charset=utf-8',html:'text/html; charset=utf-8'};

function encoding(request) {
  const allowed=new Map();
  for(const item of String(request.headers['accept-encoding']??'').split(',')) {
    const [key,...params]=item.trim().split(';');
    const quality=params.find(param=>param.trim().startsWith('q='));
    const score=quality?Number(quality.trim().slice(2)):1;
    if(Number.isFinite(score)&&score>0) allowed.set(key,score);
  }
  return ['br','gzip'].sort((a,b)=>(allowed.get(b)??0)-(allowed.get(a)??0))
    .find(key=>allowed.has(key))??'identity';
}

function send(response,status,data,headers={}) {
  const final={...headers,'Content-Length':data.length};
  for(const [key,value] of Object.entries(final)) response.setHeader(key,value);
  response.writeHead(status);
  response.end(data);
}

function sendJson(response,status,body) {
  send(response,status,Buffer.from(JSON.stringify(body)),{
    'Content-Type':'application/json; charset=utf-8',
    'Cache-Control':'no-store',
  });
}

function replyAsset(request,response,record,manifest,compression) {
  const variant=compression==='identity'?'identity':encoding(request);
  const body=record[variant];
  const headers={
    'Content-Type':mime[record.info.kind],
    'Cache-Control':record.info.kind==='html'?'no-store':'public,max-age=31536000,immutable',
    'X-Guide-Identity':manifest.identity,
    Vary:'Accept-Encoding',
  };
  if(variant!=='identity') headers['Content-Encoding']=variant;
  send(response,200,body,headers);
}

export async function openGuide(directory,options={}) {
  const manifest=await loadGuide(directory);
  const community=createCommunity({extra:options.extra??0,closedEdges:options.closedEdges??[]});
  verifyWindows(community.windows,community.services);
  const services=new Map(community.services.map(service=>[service.id,service]));
  const assets=new Map();
  const delays={services:options.servicesDelay??0,graph:options.graphDelay??0,windows:options.windowsDelay??0};
  for(const latency of Object.values(delays)) {
    if(!Number.isInteger(latency)||latency<0||latency>5000) throw new Error('延迟工况无效');
  }
  for(const [name,info] of Object.entries(manifest.assets)) {
    const body=await fs.readFile(path.join(directory,name));
    assets.set('/'+name,{info,identity:body,gzip:gzipSync(body),br:brotliCompressSync(body)});
  }
  const requests=[];
  const sockets=new Set();
  const server=createServer(async(request,response)=>{
    const url=new URL(request.url,'http://127.0.0.1');
    const trace={path:url.pathname,started:performance.now(),ended:null,status:null,length:null};
    requests.push(trace);
    response.once('finish',()=>{
      trace.status=response.statusCode;
      trace.ended=performance.now();
      trace.length=Number(response.getHeader('content-length')??0);
    });
    response.once('close',()=>{
      if(trace.ended===null) {
        trace.ended=performance.now();
        trace.status='aborted';
      }
    });
    try {
      if(request.method!=='GET') {
        sendJson(response,405,{message:'仅支持读取'});
        return;
      }
      if(url.pathname==='/data/services') {
        if(delays.services) await sleep(delays.services);
        sendJson(response,200,{version:community.version,services:community.services.map(summarizeService)});
        return;
      }
      if(url.pathname==='/data/graph') {
        if(delays.graph) await sleep(delays.graph);
        sendJson(response,200,community.graph);
        return;
      }
      if(url.pathname.startsWith('/data/windows/')) {
        const service=services.get(decodeURIComponent(url.pathname.slice('/data/windows/'.length)));
        if(!service) {
          sendJson(response,404,{message:'服务不存在'});
          return;
        }
        if(delays.windows) await sleep(delays.windows);
        sendJson(response,200,community.windows.filter(item=>item.service===service.id));
        return;
      }
      if(url.pathname==='/favicon.ico') {
        response.writeHead(204);
        response.end();
        return;
      }
      const item=assets.get(url.pathname==='/'?'/index.html':url.pathname);
      if(!item) {
        sendJson(response,404,{message:'资源不存在'});
        return;
      }
      replyAsset(request,response,item,manifest,options.compression);
    } catch(error) {
      if(!response.headersSent) sendJson(response,400,{message:'请求无效'});
      else response.destroy(error);
    }
  });
  server.on('connection',socket=>{
    sockets.add(socket);
    socket.once('close',()=>sockets.delete(socket));
  });
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  return {
    manifest,community,requests,
    url:'http://127.0.0.1:'+server.address().port,
    async stop() {
      const stopped=new Promise(resolve=>server.close(resolve));
      for(const socket of sockets) socket.destroy();
      await stopped;
    },
  };
}
