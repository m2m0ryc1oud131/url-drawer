import {urlInfo} from './core.js';
import {esc,toast} from './ui.js';

export function urlLink(url,className=''){
  try{
    const safe=urlInfo(url).url;
    return `<a class="url-link ${esc(className)}" data-url-link draggable="false" href="${esc(safe)}" target="_blank" rel="noopener noreferrer" title="더블클릭으로 열기 · Enter 또는 Ctrl/⌘+클릭으로도 열 수 있습니다" aria-label="${esc(safe)} · 더블클릭 또는 Enter로 열기">${esc(safe)}</a>`;
  }catch{return `<span class="${esc(className)}">${esc(url||'주소 로딩 중')}</span>`;}
}

export function installUrlLinks(root=document,open=async(_link,url)=>chrome.tabs.create({url,active:true}),{openKeyboard=false}={}){
  const busy=new WeakSet();
  const follow=async link=>{
    if(busy.has(link))return;busy.add(link);
    try{await open(link,urlInfo(link.getAttribute('href')).url);}catch(error){toast(error.message||'링크를 열지 못했습니다.',true);}finally{busy.delete(link);}
  };
  const click=event=>{
    const link=event.target.closest?.('a[data-url-link]');
    if(!link||!root.contains(link)||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    if(event.detail>0||openKeyboard)event.preventDefault();
    if(event.detail===0&&openKeyboard)void follow(link);
  };
  const doubleClick=async event=>{
    const link=event.target.closest?.('a[data-url-link]');
    if(!link||!root.contains(link)||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();event.stopPropagation();
    await follow(link);
  };
  root.addEventListener('click',click,true);root.addEventListener('dblclick',doubleClick);
  let disposed=false;
  const dispose=()=>{if(disposed)return;disposed=true;root.removeEventListener('click',click,true);root.removeEventListener('dblclick',doubleClick);window.removeEventListener('pagehide',dispose);};
  window.addEventListener('pagehide',dispose,{once:true});return dispose;
}
