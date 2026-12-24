import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUrls, urlInfo, collectTabs, copyText, withoutExisting, validateBackup, backupTabs, cleanLink, buildTabOverview, contextUrls, matchRecord, LIMITS, appendGroupTabs, groupOrder, moveTabOrder, tabDropOrder, groupTabIndices, isLocalUrl } from '../src/core.js';

test('복원 중인 탭의 웹 주소를 목록과 탭 묶음에 포함한다', () => {
  const tab = { id: 1, windowId: 1, index: 0, url: 'about:blank', pendingUrl: 'https://example.test/restore' };
  assert.equal(collectTabs([tab], 1).rows[0].url, tab.pendingUrl);
  assert.equal(buildTabOverview([tab], 1).current.web, 1);
  assert.equal(collectTabs([{ ...tab, url: tab.pendingUrl, pendingUrl: 'chrome://newtab/' }], 1).rows[0].url, tab.pendingUrl);
});

test('묶음 검색의 대상은 일치하는 탭 인덱스이며 같은 URL의 탭도 각각 구분한다',()=>{
  const tabs=[{title:'남길 탭',url:'https://same.example/',note:'유지'},{title:'삭제 대상',url:'https://same.example/',note:'보관'},{title:'다른 탭',url:'https://other.example/',note:'삭제 대상 메모'}];
  assert.deepEqual(groupTabIndices(tabs,'삭제 대상'),[1,2]);assert.deepEqual(groupTabIndices(tabs,' SAME.EXAMPLE '),[0,1]);assert.deepEqual(groupTabIndices(tabs,''),[0,1,2]);assert.deepEqual(groupTabIndices(tabs,'없음'),[]);
  const mixed=[{title:'로컬 서버',url:'http://127.0.0.1:8780/play',note:''},{title:'웹',url:'https://example.com/',note:''},{title:'파일',url:'file:///D:/note.html',note:''}];
  assert.equal(isLocalUrl('http://localhost:8780/'),true);assert.equal(isLocalUrl('https://example.com/'),false);
  assert.deepEqual(groupTabIndices(mixed,'','local'),[0,2]);assert.deepEqual(groupTabIndices(mixed,'','web'),[1]);assert.deepEqual(groupTabIndices(mixed,'파일','local'),[2]);
});

test('드래그 삽입은 앞·뒤·처음·끝과 자기 위치를 정확히 구분한다',()=>{
  assert.deepEqual(tabDropOrder(4,0,2),[1,0,2,3]);
  assert.deepEqual(tabDropOrder(4,0,3),[1,2,0,3]);
  assert.deepEqual(tabDropOrder(4,3,0),[3,0,1,2]);
  assert.deepEqual(tabDropOrder(4,0,4),[1,2,3,0]);
  assert.deepEqual(tabDropOrder(4,1,1),[0,1,2,3]);
  assert.deepEqual(tabDropOrder(4,1,2),[0,1,2,3]);
  assert.throws(()=>tabDropOrder(4,0,5));assert.throws(()=>tabDropOrder(4,0,-1));
});

test('묶음 정렬은 중복 탭을 지우지 않으며 같은 기준은 기존 순서를 유지한다',()=>{
  const tabs=[{title:'자료 10',url:'https://z.example/',note:'첫 중복'},{title:'자료 2',url:'https://a.example/'},{title:'자료 1',url:'https://z.example/',note:'둘째 중복'}];
  assert.deepEqual(groupOrder(tabs,'title'),[2,1,0]);assert.deepEqual(groupOrder(tabs,'site'),[1,0,2]);
  assert.deepEqual(groupOrder(tabs,'url'),[1,0,2]);assert.deepEqual(groupOrder(tabs,'reverse'),[2,1,0]);
  assert.deepEqual(moveTabOrder(3,0,2),[1,2,0]);assert.deepEqual(moveTabOrder(3,2,0),[2,0,1]);
  assert.equal(tabs[0].note,'첫 중복');assert.throws(()=>moveTabOrder(3,0,3));assert.throws(()=>groupOrder(tabs,'unknown'));
});

test('탭 묶음 추가는 기존 순서·메모·중복을 유지하고 새 주소만 뒤에 붙인다',()=>{
  const old=[{url:'https://a.example/?q=1#one',title:'기존',note:'메모 보존',pinned:true},{url:'https://a.example/?q=1#one',title:'중복 원본'}];
  const incoming=[{url:old[0].url,title:'덮어쓰면 안 됨',note:'다른 메모'},{url:'https://b.example/',title:'추가'},{url:'https://b.example/',title:'입력 중복'},{url:'https://a.example/?q=1#two'}];
  const result=appendGroupTabs(old,incoming);
  assert.equal(result.added,2);assert.equal(result.skipped,2);assert.equal(result.tabs.length,4);
  assert.equal(result.tabs[0].note,'메모 보존');assert.ok(result.tabs[0].pinned);assert.equal(result.tabs[1].title,'중복 원본');
  assert.equal(result.tabs[3].url,'https://a.example/?q=1#two');assert.equal(old.length,2);
  assert.equal(appendGroupTabs(old,incoming,false).tabs.length,6);
});
test('추가 탭 검증·합산 1000개 상한은 조용히 잘라내지 않는다',()=>{
  const old=[{url:'https://keep.example/',note:'유지'}];
  assert.throws(()=>appendGroupTabs(old,[{url:'https://valid.example/'},{url:'javascript:alert(1)'}]));
  assert.throws(()=>appendGroupTabs(old,Array.from({length:1000},(_,i)=>({url:`https://large.example/${i}`}))),/1,000/);
  assert.throws(()=>appendGroupTabs(old,[]));assert.equal(old.length,1);
});

const chatUrls = [
  'https://example.org/course/1',
  'https://example.org/course/2',
  'https://example.org/course/3'
];
test('일반 링크와 즐겨찾기 목록은 서로 섞이지 않고 휴지통도 제외한다', () => {
  const regular = {type:'link',favorite:false,archived:false}, favorite = {...regular,favorite:true};
  assert.equal(matchRecord(regular,{view:'inbox'}),true); assert.equal(matchRecord(favorite,{view:'inbox'}),false);
  assert.equal(matchRecord(favorite,{view:'favorites'}),true); assert.equal(matchRecord(regular,{view:'favorites'}),false);
  assert.equal(matchRecord({...favorite,deletedAt:123},{view:'favorites'}),false);
});
test('브라우저 우클릭은 링크·선택 URL·현재 페이지를 구별한다', () => {
  assert.equal(contextUrls({linkUrl:'https://link.example/a',selectionText:'https://selected.example/'})[0].url,'https://link.example/a');
  assert.equal(contextUrls({selectionText:'https://a.example/\nhttps://b.example/\nhttps://a.example/'}).length,2);
  assert.equal(contextUrls({pageUrl:'https://page.example/'},{title:'페이지'})[0].title,'페이지');
  assert.throws(() => contextUrls({selectionText:'일반 텍스트',pageUrl:'https://page.example/'}));
  assert.throws(() => contextUrls({linkUrl:'javascript:alert(1)'}));
  assert.deepEqual(contextUrls({pageUrl:'https://private.example/'},{incognito:true}),[]);
});
test('팝업 총 탭 수는 내부 탭을 포함하고 웹·중복·다른 창을 구분한다', () => {
  const data = buildTabOverview([
    { id: 1, windowId: 1, index: 0, url: 'https://example.com/a', active: true },
    { id: 2, windowId: 1, index: 1, url: 'https://example.com/a' },
    { id: 3, windowId: 1, index: 2, url: 'chrome://extensions' },
    { id: 4, windowId: 2, index: 0, url: 'https://other.example/b' },
    { id: 5, windowId: 3, index: 0, url: 'https://private.example/', incognito: true }
  ], 1);
  assert.equal(data.current.total, 3); assert.equal(data.current.web, 2); assert.equal(data.current.unique, 1);
  assert.equal(data.current.duplicates, 1); assert.equal(data.current.other, 1);
  assert.equal(data.all.total, 4); assert.equal(data.all.windows, 2); assert.equal(data.rows[0].active, true);
  assert.equal(data.rows[0].title, 'example.com');
  assert.deepEqual(data.current.domains, [{ host: 'example.com', count: 2 }]);
  assert.equal(data.rows.find(r => r.id === 3).savable, false); assert.ok(!data.rows.some(r => r.id === 5));
});
test('팝업 중복 판단은 쿼리와 해시를 구분하고 로딩 중인 탭도 총수에 포함한다', () => {
  const urls = ['https://example.com/?q=1', 'https://example.com/?q=2', 'https://example.com/?q=1#part', 'https://example.com/?q=1'];
  const data = buildTabOverview([...urls.map((url, i) => ({ id:i, index:i, windowId:1, url })), { id: 9, index:4, windowId:1 }], 1);
  assert.equal(data.current.total, 5); assert.equal(data.current.duplicates, 1); assert.equal(data.current.other, 1); assert.equal(data.current.unique, 3);
});
test('사용자가 제시한 대화 주소 3개를 순서와 경로 그대로 처리한다', () => {
  assert.deepEqual(parseUrls(chatUrls.join('\n')).valid.map(r => r.url), chatUrls);
});
test('CRLF·탭·빈 줄·목록 기호·짧은 설명을 처리한다', () => {
  const result = parseUrls(`\r\n - ${chatUrls[0]}\r\n2. ${chatUrls[1]}\t${chatUrls[2]}\r\n참고 https://example.com/docs`);
  assert.equal(result.valid.length, 4); assert.equal(result.invalid.length, 0);
});
test('쿼리·해시·괄호·쉼표·인코딩은 손상하지 않는다', () => {
  const url = 'https://example.com/path_(1)/?q=a,b&ref=%ED%95%9C#part';
  assert.equal(parseUrls(url).valid[0].url, url);
});
test('중복은 처음 순서를 유지하며 옵션으로 모두 보존할 수 있다', () => {
  const input = `${chatUrls[0]}\n${chatUrls[1]}\n${chatUrls[0]}`;
  assert.equal(parseUrls(input).duplicates, 1); assert.equal(parseUrls(input, false).valid.length, 3);
});
test('스킴 없는 단독 주소만 HTTPS 보정한다', () => {
  assert.equal(parseUrls('example.com/a').valid[0].url, 'https://example.com/a');
  assert.equal(parseUrls('아무 메모 문장입니다').valid.length, 0);
});
test('지원하지 않는 스킴·자격 증명은 실행 후보에 포함하지 않는다', () => {
  for (const value of ['javascript:alert(1)', 'data:text/html,test', 'file:///C:/test', 'chrome://settings', 'https://name:password@example.com']) assert.throws(() => urlInfo(value));
  const result = parseUrls(`${chatUrls[0]}\njavascript:alert(1)`); assert.equal(result.valid.length, 1); assert.equal(result.invalid.length, 1);
});
test('주소 정규화는 경로와 쿼리의 의미를 지우지 않는다', () => {
  assert.equal(urlInfo('HTTPS://EXAMPLE.COM:443/A?q=1#b').key, 'https://example.com/A?q=1#b');
  assert.notEqual(urlInfo('https://example.com/a').key, urlInfo('https://example.com/A').key);
});
test('1000개·1MB 상한은 잘라내지 않고 오류로 알려준다', () => {
  assert.throws(() => parseUrls(Array(1001).fill('https://example.com').join('\n')), /1,000/);
  assert.throws(() => parseUrls('가'.repeat(LIMITS.input)), /1MB/);
});
test('전체 탭 복사는 기준 창과 탭 순서를 유지하고 비공개·내부 주소를 제외한다', () => {
  const tabs = [
    { id: 1, windowId: 1, index: 2, url: chatUrls[2] },
    { id: 2, windowId: 2, index: 0, url: 'https://other.example/' },
    { id: 3, windowId: 1, index: 0, url: chatUrls[0] },
    { id: 4, windowId: 1, index: 1, url: chatUrls[1] },
    { id: 5, windowId: 1, index: 3, url: 'chrome://settings' },
    { id: 6, windowId: 1, index: 4, url: 'https://private.example/', incognito: true }
  ];
  const result = collectTabs(tabs, 1); assert.equal(result.excluded.length, 2);
  assert.equal(copyText(result.rows), chatUrls.join('\n'));
  assert.equal(collectTabs(tabs, 1, true).rows.length, 4);
});
test('복사→붙여넣기에서 중복과 순서를 보존할 수 있다', () => {
  const rows = [...chatUrls, chatUrls[0]].map(url => ({ url }));
  assert.deepEqual(parseUrls(copyText(rows), false).valid.map(r => r.url), rows.map(r => r.url));
});
test('복원 중복 제외는 URL별 개수로 판단한다', () => {
  const tabs = [chatUrls[0], chatUrls[0], chatUrls[1]].map(url => ({ url }));
  const result = withoutExisting(tabs, [{ url: chatUrls[0] }], true);
  assert.equal(result.skipped, 1); assert.deepEqual(result.tabs.map(t => t.url), [chatUrls[0], chatUrls[1]]);
});
test('큰 메모·태그·잘못된 백업은 원문을 자르지 않고 거절한다', () => {
  assert.throws(() => cleanLink({ url: chatUrls[0], note: 'a'.repeat(10001) }), /10,000/);
  assert.throws(() => cleanLink({ url: chatUrls[0], tags: Array(11).fill('x') }), /10개/);
  assert.throws(() => validateBackup('{bad'), /JSON/);
  assert.throws(() => validateBackup(JSON.stringify({ app: 'url-drawer', schemaVersion: 2, records: [] })), /형식/);
});
test('백업에서 예약 ID·위험한 URL·중복 ID는 거절한다', () => {
  const backup = records => JSON.stringify({ app: 'url-drawer', schemaVersion: 1, records });
  assert.throws(() => validateBackup(backup([{ id: '__job', type: 'link', url: chatUrls[0] }])), /ID/);
  assert.throws(() => validateBackup(backup([{ id: 'a', type: 'link', url: 'javascript:alert(1)' }])));
  assert.throws(() => validateBackup(backup([{ id: 'a', type: 'link', url: chatUrls[0] }, { id: 'a', type: 'link', url: chatUrls[1] }])), /ID/);
});
test('백업 복원은 묶음 선택·휴지통 제외·중복 보존 옵션을 구별한다',()=>{
  const records=[{id:'g',type:'group',tabs:[{url:chatUrls[0]},{url:chatUrls[0]}]},{id:'l',type:'link',url:chatUrls[1]},{id:'d',type:'link',url:chatUrls[2],deletedAt:1}];
  assert.equal(backupTabs(records,'group:g').length,2);
  assert.equal(backupTabs(records,'group:g',true).length,1);
  assert.equal(backupTabs(records,'all').length,3);
  assert.deepEqual(backupTabs(records,'links').map(tab=>tab.url),[chatUrls[1]]);
  assert.throws(()=>backupTabs(records,'group:missing'));
});
test('백업에 저장한 폴더 탭 순서·고정 정보를 파일 왕복 후 복원한다',()=>{
  const records=[2,0,1].map(order=>({id:`t${order}`,type:'link',url:`https://example.com/${order}`,folderId:'f',tabState:{order,index:order,windowOrder:0,pinned:order===0}}));
  const raw=JSON.stringify({app:'url-drawer',schemaVersion:1,records});
  const tabs=backupTabs(validateBackup(raw),'links');
  assert.deepEqual(tabs.map(tab=>tab.url),[0,1,2].map(n=>`https://example.com/${n}`));assert.equal(tabs[0].pinned,true);
  assert.throws(()=>cleanLink({...records[0],tabState:{order:-1}}));
});
test('백업 복원 상한과 잘못된 최상위 JSON을 조용히 잘라내지 않는다',()=>{
  assert.throws(()=>backupTabs(Array.from({length:1001},(_,i)=>({id:String(i),type:'link',url:`https://example.com/${i}`})),'links'),/1,000/);
  assert.throws(()=>validateBackup('null'),/형식/);
});
import { bookmarkMarkup } from '../src/bookmark-html.js';

test('북마크 HTML의 태그, 속성, 주석, 스크립트가 조각 경계에 걸쳐도 같은 토큰을 읽는다', () => {
  const input = '<DL><!-- <DT> --!><DT><a ICON="data:image/png;base64,abc>" href = \'https://a.test/?a=1&amp;b=2\' ADD_DATE=1700000000 LAST_MODIFIED="1701234567">한글</a><script>"<DT>"</script><DT><A HREF=https://b.test/>둘</A></DL>';
  const tags = [
    ['dl', false, {}], ['dt', false, {}],
    ['a', false, {href:'https://a.test/?a=1&amp;b=2',add_date:'1700000000',last_modified:'1701234567'}], ['a', true, {}],
    ['script', false, {}], ['script', true, {}],
    ['dt', false, {}], ['a', false, {href:'https://b.test/'}], ['a', true, {}], ['dl', true, {}]
  ];
  for (let i = 1; i < input.length; i++) {
    const actual = [], titles = [];
    const scan = bookmarkMarkup((...tag) => actual.push(tag), text => titles.push(text), 100);
    scan(input.slice(0, i));
    scan(input.slice(i), true);
    assert.deepEqual(actual, tags, `태그 경계 ${i}`);
    assert.equal(titles.join(''), '한글둘', `제목 경계 ${i}`);
  }
});
