import { getLanguage } from './i18n.js';

export function confirmRemoval({ title, description, items = [], actionLabel = '휴지통으로 이동' }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'delete-dialog removal-dialog';
  dialog.setAttribute('aria-label', title);
  const form = document.createElement('form'), heading = document.createElement('h2'), copy = document.createElement('p');
  form.method = 'dialog';
  heading.textContent = title;
  copy.textContent = description;
  form.append(heading, copy);
  if (items.length) {
    const list = document.createElement('ul');
    for (const text of items.slice(0, 8)) { const item = document.createElement('li'); item.textContent = text; list.append(item); }
    if (items.length > 8) { const item = document.createElement('li'); item.textContent = `외 ${items.length - 8}개`; list.append(item); }
    form.append(list);
  }
  const actions = document.createElement('div'), cancel = document.createElement('button'), confirm = document.createElement('button');
  actions.className = 'toolbar removal-actions';
  cancel.type = 'button'; cancel.textContent = '취소'; cancel.onclick = () => dialog.close();
  confirm.type = 'submit'; confirm.value = 'confirm'; confirm.textContent = actionLabel; confirm.className = 'primary';
  actions.append(cancel, confirm);
  form.append(actions); dialog.append(form); document.body.append(dialog);
  const closed = new Promise(resolve => dialog.addEventListener('close', () => { dialog.remove(); resolve(dialog.returnValue === 'confirm'); }, { once: true }));
  dialog.showModal();
  cancel.focus();
  return closed;
}

export async function confirmDeletion({title,description,items=[]}){
  const dialog=document.createElement('dialog');dialog.className='delete-dialog permanent-dialog';
  dialog.setAttribute('aria-label',title);
  const heading=document.createElement('h2'),copy=document.createElement('p'),list=document.createElement('ul'),cancel=document.createElement('button'),next=document.createElement('button'),actions=document.createElement('div');
  heading.textContent=title;copy.textContent=description;
  for(const text of items.slice(0,100)){const li=document.createElement('li');li.textContent=text;list.append(li);}
  if(items.length>100){const li=document.createElement('li');li.textContent=`외 ${items.length-100}개`;list.append(li);}
  actions.className='toolbar removal-actions';cancel.textContent='취소';cancel.dataset.deleteCancel='';next.textContent='대상 확인 · 계속';next.dataset.deleteNext='';actions.append(cancel,next);
  dialog.append(heading,copy,list,actions);document.body.append(dialog);
  return new Promise(resolve=>{
    let result=null;
    dialog.addEventListener('close',()=>{dialog.remove();resolve(result);},{once:true});
    cancel.onclick=()=>dialog.close();
    next.onclick=()=>{
      const isEn = getLanguage() === 'en';
      heading.textContent = isEn ? 'Confirm Permanent Deletion' : '영구 삭제 확인';
      copy.textContent = isEn
        ? 'Permanently deleted data cannot be restored. Check both boxes below and type "DELETE".'
        : '영구 삭제한 자료는 복원할 수 없습니다. 아래 두 항목을 확인하고 “삭제합니다”를 입력하세요.';
      const target=document.createElement('input'),permanent=document.createElement('input'),phrase=document.createElement('input'),field=document.createElement('label');
      target.type=permanent.type='checkbox';target.dataset.deleteAgreeTarget='';permanent.dataset.deleteAgreePermanent='';
      for(const [input,text] of [
        [target, isEn ? 'I have verified the items to delete.' : '삭제할 항목을 확인했습니다.'],
        [permanent, isEn ? 'I understand this cannot be undone.' : '영구 삭제 후 복원할 수 없다는 점을 확인했습니다.']
      ]){const label=document.createElement('label');label.className='check';label.append(input,document.createTextNode(text));dialog.insertBefore(label,actions);}
      phrase.autocomplete='off';phrase.spellcheck=false;phrase.dataset.deletePhrase='';phrase.setAttribute('aria-label', isEn ? 'Type DELETE' : '삭제합니다 직접 입력');
      phrase.addEventListener('paste',event=>event.preventDefault());phrase.addEventListener('drop',event=>event.preventDefault());
      field.textContent = isEn ? 'Type directly: DELETE' : '직접 입력: 삭제합니다';field.append(phrase);dialog.insertBefore(field,actions);
      next.textContent = isEn ? 'Delete Permanently' : '영구 삭제';next.className='danger';next.dataset.deleteFinal='';delete next.dataset.deleteNext;
      const accepted = value => value === '삭제합니다' || value === 'DELETE';
      const validate=()=>{next.disabled = !(target.checked&&permanent.checked&&accepted(phrase.value));};
      for(const input of [target,permanent,phrase])input.addEventListener('input',validate);
      next.onclick=()=>{if(next.disabled)return;result={phrase:'삭제합니다',agreeTarget:target.checked,agreePermanent:permanent.checked};dialog.close();};validate();phrase.focus();
    };
    dialog.showModal();cancel.focus();
  });
}
