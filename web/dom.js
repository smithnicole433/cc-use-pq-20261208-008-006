export function make(tag,text='',attrs={}) {
  const element=document.createElement(tag);
  element.textContent=text;
  for (const [key,value] of Object.entries(attrs)) {
    if (value===undefined) continue;
    if (key==='class') element.className=value;
    else element.setAttribute(key,String(value));
  }
  return element;
}

export function button(text,id,attrs={}) {
  return make('button',text,{type:'button',id,...attrs});
}

export function select(options,id,current) {
  const node=make('select','',{id});
  for (const option of options) {
    const item=make('option',option.label,{value:option.value??option.id});
    if (String(option.value??option.id)===String(current)) item.selected=true;
    node.append(item);
  }
  return node;
}

export function field(label,input) {
  const wrapper=make('label',label);
  wrapper.append(input);
  return wrapper;
}

export async function getJson(path,options={}) {
  const result=await fetch(path,{cache:'no-store',signal:options.signal});
  if (!result.ok) throw new Error('服务暂不可用 '+result.status);
  return result.json();
}

export function alertText(root,text) {
  root.replaceChildren(make('p',text,{role:'alert',class:'notice'}));
}

export function marker(name) {
  performance.mark(name);
}

export function serviceHeader(service) {
  const header=make('header','',{class:'feature-heading'});
  header.append(make('h2',service.title),make('p',service.description));
  return header;
}
