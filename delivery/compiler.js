import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promises as fs} from 'node:fs';
import {rollup} from 'rollup';
import {createHash} from 'node:crypto';
import {brotliCompressSync,gzipSync} from 'node:zlib';

const root=fileURLToPath(new URL('../',import.meta.url));
const types={'.js':'script','.css':'style','.html':'html'};

export function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function fileType(name) {
  return types[path.extname(name)];
}

async function fileInfo(base,name,imports=[],dynamic=[],sources=[]) {
  const data=await fs.readFile(path.join(base,name));
  return {
    kind:fileType(name),
    bytes:data.length,
    gzip:gzipSync(data).length,
    brotli:brotliCompressSync(data).length,
    hash:digest(data),
    imports,
    dynamic,
    sources,
  };
}

function sortedJson(value) {
  return JSON.stringify(value);
}

export function manifestIdentity(manifest) {
  return digest(sortedJson({
    layout:manifest.layout,
    entrance:manifest.entrance,
    assets:manifest.assets,
    features:manifest.features,
  }));
}

export function staticClosure(manifest,entry) {
  const result=new Set();
  const pending=[entry];
  while(pending.length) {
    const name=pending.pop();
    if(result.has(name)) continue;
    if(!Object.hasOwn(manifest.assets,name)) throw new Error('清单依赖不存在 '+name);
    result.add(name);
    pending.push(...manifest.assets[name].imports);
  }
  return result;
}

export function featureAssets(manifest,feature) {
  if(!Object.hasOwn(manifest.features,feature)) throw new Error('未知功能');
  const start=staticClosure(manifest,manifest.entrance);
  const needed=staticClosure(manifest,manifest.features[feature]);
  return new Set([...needed].filter(name=>!start.has(name)));
}

export function checkManifest(manifest) {
  if(manifest.schema!==1||!['lazy','eager'].includes(manifest.layout)||
      !manifest.assets||!Object.hasOwn(manifest.assets,manifest.entrance)||
      !manifest.features||!['route','slots'].every(name=>Object.hasOwn(manifest.features,name))) {
    throw new Error('无效构建清单');
  }
  for(const [name,asset] of Object.entries(manifest.assets)) {
    if(name.includes('..')||name.includes('\\')||name.startsWith('/')||
        fileType(name)!==asset.kind||!asset.kind||
        !/^[a-f0-9]{64}$/.test(asset.hash)||
        ['bytes','gzip','brotli'].some(key=>!Number.isSafeInteger(asset[key])||asset[key]<0)||
        ['imports','dynamic','sources'].some(key=>!Array.isArray(asset[key]))) {
      throw new Error('无效资源 '+name);
    }
    for(const ref of [...asset.imports,...asset.dynamic]) {
      if(!Object.hasOwn(manifest.assets,ref)||manifest.assets[ref].kind!=='script') {
        throw new Error('未知脚本依赖 '+ref);
      }
    }
  }
  if(manifest.assets[manifest.entrance].kind!=='script'||
      !Object.hasOwn(manifest.assets,'index.html')||!Object.hasOwn(manifest.assets,'guide.css')) {
    throw new Error('缺少页面入口');
  }
  for(const feature of ['route','slots']) featureAssets(manifest,feature);
  if(manifest.identity!==manifestIdentity(manifest)) throw new Error('清单身份错误');
  return manifest;
}

export async function compileGuide(directory,layout='lazy') {
  if(!['lazy','eager'].includes(layout)) throw new Error('未知构建模式');
  directory=path.resolve(directory);
  await fs.mkdir(path.dirname(directory),{recursive:true});
  const scratch=await fs.mkdtemp(path.join(path.dirname(directory),'.guide-build-'));
  const assets={};
  let entrance;
  const features={};
  try {
    const bundle=await rollup({input:path.join(root,'web/shell.js')});
    let output;
    try {
      ({output}=await bundle.write({
        dir:scratch,
        format:'esm',
        inlineDynamicImports:layout==='eager',
        entryFileNames:'code/[name].[hash].js',
        chunkFileNames:'code/[name].[hash].js',
        compact:true,
      }));
    } finally {
      await bundle.close();
    }
    for(const chunk of output.sort((a,b)=>a.fileName.localeCompare(b.fileName))) {
      if(chunk.type!=='chunk') throw new Error('未识别构建资源');
      if(chunk.isEntry) entrance=chunk.fileName;
      const sources=Object.keys(chunk.modules).map(name=>path.relative(root,name).split(path.sep).join('/')).sort();
      assets[chunk.fileName]=await fileInfo(scratch,chunk.fileName,chunk.imports,chunk.dynamicImports,sources);
      if(sources.includes('web/features/wayfinding.js')) features.route=chunk.fileName;
      if(sources.includes('web/features/timetable.js')) features.slots=chunk.fileName;
    }
    if(!entrance||!features.route||!features.slots) throw new Error('功能发布物不完整');
    const html=await fs.readFile(path.join(root,'web/index.html'),'utf8');
    await fs.writeFile(path.join(scratch,'index.html'),html.replace('{{SCRIPT}}','/'+entrance));
    await fs.copyFile(path.join(root,'web/guide.css'),path.join(scratch,'guide.css'));
    assets['index.html']=await fileInfo(scratch,'index.html');
    assets['guide.css']=await fileInfo(scratch,'guide.css');
    const manifest={schema:1,layout,entrance,assets,features};
    manifest.identity=manifestIdentity(manifest);
    checkManifest(manifest);
    await fs.writeFile(path.join(scratch,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
    try {
      await fs.rename(scratch,directory);
    } catch(error) {
      if(!['EEXIST','ENOTEMPTY'].includes(error.code)) throw error;
      const existing=await loadGuide(directory);
      if(existing.identity!==manifest.identity) throw new Error('构建目录已有其他版本');
    }
    return manifest;
  } finally {
    await fs.rm(scratch,{recursive:true,force:true});
  }
}

export async function loadGuide(directory) {
  const manifest=checkManifest(JSON.parse(await fs.readFile(path.join(directory,'manifest.json'),'utf8')));
  for(const [name,info] of Object.entries(manifest.assets)) {
    const bytes=await fs.readFile(path.join(directory,name));
    if(bytes.length!==info.bytes||digest(bytes)!==info.hash||
      gzipSync(bytes).length!==info.gzip||brotliCompressSync(bytes).length!==info.brotli) {
      throw new Error('发布物内容不匹配 '+name);
    }
  }
  return manifest;
}

export function assetBudget(manifest) {
  const initial=staticClosure(manifest,manifest.entrance);
  const unique=new Set(Object.keys(manifest.assets).filter(name=>manifest.assets[name].kind==='script'));
  const size=names=>[...names].reduce((sum,name)=>sum+manifest.assets[name].gzip,0);
  const route=featureAssets(manifest,'route');
  const slots=featureAssets(manifest,'slots');
  return {
    layout:manifest.layout,
    identity:manifest.identity,
    initialGzip:size(initial),
    routeGzip:size(route),
    slotsGzip:size(slots),
    sharedDeferredGzip:size(new Set([...route].filter(name=>slots.has(name)))),
    allScriptGzip:size(unique),
    initial:[...initial],
    route:[...route],
    slots:[...slots],
  };
}
