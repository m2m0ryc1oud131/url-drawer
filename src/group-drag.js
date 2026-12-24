// One delegated controller per screen. Animation exists only during an active drag.
export function installGroupDrag({getState,onMove,onMore,onError}) {
  const controller=new AbortController(),options={signal:controller.signal};
  let drag=null,frame=0,previousTime=0,lastLoad=0,pointer=null,indicator=null;
  function clearIndicator(){
    if(indicator){indicator.classList.remove('group-drop-before','group-drop-after','group-drop-edge');indicator=null;}
  }
  function stopFrame(){if(frame)cancelAnimationFrame(frame);frame=0;previousTime=0;}
  function clear(){
    stopFrame();clearIndicator();drag?.source.classList.remove('group-drag-source');
    drag=null;pointer=null;document.body.classList.remove('group-dragging','group-drag-active');
    const status=document.querySelector('#group-drag-status');if(status)status.textContent='';
  }
  function valid(){
    const state=getState();
    return drag && drag.source.isConnected && state.editor?.id===drag.id && state.sequence===drag.sequence && state.editor.tabs.length===drag.length && !state.query && !state.editor.deletedAt;
  }
  function targetAt(target,y){
    const edge=target?.closest('[data-group-edge]');
    if(edge)return {element:edge,slot:edge.dataset.groupEdge==='top'?0:drag.length,kind:'group-drop-edge'};
    let row=target?.closest('[data-group-row]');
    if(!row && target?.closest('#group-tabs')){
      const rows=[...document.querySelectorAll('#group-tabs [data-group-row]')];
      row=rows.find(el=>el.getBoundingClientRect().bottom>=y)||rows.at(-1);
    }
    if(!row)return null;
    const rect=row.getBoundingClientRect(),after=y>=rect.top+rect.height/2;
    return {element:row,slot:Number(row.dataset.groupRow)+(after?1:0),kind:after?'group-drop-after':'group-drop-before'};
  }
  function showTarget(target){
    clearIndicator();if(!target)return;
    indicator=target.element;indicator.classList.add(target.kind);
    const status=document.querySelector('#group-drag-status');
    if(status)status.textContent=target.slot===0?'맨 위에 놓기':target.slot===drag.length?'맨 아래에 놓기':`${target.slot}번 탭 뒤에 놓기`;
  }
  function animate(time){
    frame=0;if(!valid()){clear();return;}
    const list=document.querySelector('#group-tabs');if(!list||!pointer)return;
    const rect=list.getBoundingClientRect(),dt=previousTime?Math.min(32,time-previousTime):16;previousTime=time;
    const top=Math.max(rect.top,0),bottom=Math.min(rect.bottom,innerHeight);
    const inColumn=pointer.x>=rect.left&&pointer.x<=rect.right;
    if(inColumn && pointer.y>=top-30 && pointer.y<=bottom+30){
      const edge=62;
      const direction=pointer.y<top+edge?-Math.min(1,(top+edge-pointer.y)/edge):pointer.y>bottom-edge?Math.min(1,(pointer.y-bottom+edge)/edge):0;
      if(direction){
        // Extend the list without replacing the source node or ending the native drag.
        if(direction>0 && list.scrollHeight-list.scrollTop-list.clientHeight<120 && time-lastLoad>450){onMore();lastLoad=time;}
        list.scrollTop+=direction*dt*0.8;
      }
      // Also move the page if the list reaches beyond the visible window.
      if(pointer.y<45 && rect.top<0)window.scrollBy(0,-dt*0.65);
      if(pointer.y>innerHeight-45 && rect.bottom>innerHeight)window.scrollBy(0,dt*0.65);
      const under=document.elementFromPoint(pointer.x,pointer.y);
      showTarget(targetAt(under,pointer.y));
    }
    frame=requestAnimationFrame(animate);
  }
  document.addEventListener('dragstart',event=>{
    const row=event.target.closest('[data-group-row]'),handle=event.target.closest('[data-group-drag]'),state=getState();
    if(!row || state.query || state.editor?.deletedAt)return;
    if(!handle && event.target.closest('a,input,textarea,button,select,summary,label'))return;
    if(handle?.disabled||!event.dataTransfer)return;
    clear();drag={index:Number(row.dataset.groupRow),id:state.editor.id,sequence:state.sequence,length:state.editor.tabs.length,source:row};
    event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',String(drag.index));
    row.classList.add('group-drag-source');document.body.classList.add('group-drag-active');
    lastLoad=0;
  },options);
  document.addEventListener('dragover',event=>{
    if(!drag)return;if(!valid()){clear();return;}
    // Showing drop targets during dragstart can cancel Chromium's native drag.
    // Reveal the overlays after the first dragover, without moving any card.
    document.body.classList.add('group-dragging');
    pointer={x:event.clientX,y:event.clientY};
    const target=targetAt(event.target,event.clientY);
    if(!target){clearIndicator();stopFrame();return;}
    event.preventDefault();event.dataTransfer.dropEffect='move';showTarget(target);
    if(!frame)frame=requestAnimationFrame(animate);
  },options);
  document.addEventListener('drop',event=>{
    if(!drag)return;
    const target=valid()?targetAt(event.target,event.clientY):null,source=drag.index;
    if(target)event.preventDefault();clear();
    if(target)Promise.resolve(onMove(source,target.slot)).catch(onError);
  },options);
  document.addEventListener('dragend',clear,options);
  document.addEventListener('dragleave',event=>{
    if(!drag)return;
    if(event.clientX<=0||event.clientY<=0||event.clientX>=innerWidth||event.clientY>=innerHeight){stopFrame();clearIndicator();pointer=null;}
  },options);
  document.addEventListener('keydown',event=>{if(event.key==='Escape')clear();},options);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)clear();},options);
  const dispose=()=>{clear();controller.abort();};
  window.addEventListener('pagehide',dispose,{...options,once:true});
  return dispose;
}
