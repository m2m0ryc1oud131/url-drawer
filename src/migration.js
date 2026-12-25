import {LIMITS,bytes,canonical,cleanLink,cleanGroup,cleanTab,validateBackup,fingerprint,uid,openingSettings,validTabDelay,validOpenTarget,validTabBatch,archiveOptions,DRAWER_DEFAULTS} from './core.js';
import {transaction} from './database.js';
import {menuSettings} from './context-menu.js';
import { cleanFolder, folderHierarchy } from './core.js';
import { redactSecrets } from './data-protect.js';
import {
  collectFullExtras,
  importFullExtras,
  summarizeExtras,
  validateArchiveManifest,
  validateClosedTabNoteSection,
  validateCustomCategories,
  validateSecretVaultSection,
  validateTrashedFolders,
} from './full-snapshot.js';

const libraryTypes=['folder','link','group'];
const recoveryTypes=['recovery.manual','recovery.auto','recovery.closed'];
const settingKeys=['automatic','startupPrompt','autoRestore'];
const optionalBooleans=['autoStart','multipleDrawerTabs','preserveBookmarkFolders'];
const VALID_THEME_MODES=new Set(['auto','christmas','off']);
const isRecovery=r=>recoveryTypes.includes(r.type);
const payloadOf=data=>{const {integrity,...payload}=data;return payload;};
const digest=data=>fingerprint(canonical(data));
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=100&&!id.startsWith('__');

// Files contain portable values only; browser permissions, directory handles and jobs stay local.
export async function createMigration(version, extraInputs = {}){
  const all=await transaction('readonly',db=>db.all());
  const settings={...DRAWER_DEFAULTS};
  const storedSettings=all.find(r=>r.id==='__settings')?.value;
  for(const key of Object.keys(settings))if(typeof storedSettings?.[key]==='boolean')settings[key]=storedSettings[key];
  Object.assign(settings,openingSettings(storedSettings));
  settings.archiveOptions=archiveOptions(storedSettings?.archiveOptions);
  settings.contextMenus=menuSettings(storedSettings?.contextMenus);
  if (['off','daily','weekly'].includes(storedSettings?.backupInterval)) settings.backupInterval = storedSettings.backupInterval;
  if (['skip','keep','newer'].includes(storedSettings?.duplicatePolicy)) settings.duplicatePolicy = storedSettings.duplicatePolicy;
  const extras = await collectFullExtras({
    allDbRecords: all,
    storage: extraInputs.storage,
    closedNoteUrls: extraInputs.closedNoteUrls || [],
    closedNotePending: extraInputs.closedNotePending || [],
    closedNoteSavedAt: extraInputs.closedNoteSavedAt || 0,
    closedNoteEnabled: extraInputs.closedNoteEnabled === true,
    recentSessionUrls: extraInputs.recentSessionUrls || [],
    archiveManifest: extraInputs.archiveManifest || null,
    includeRecovery: false,
    includeTrashedFolders: true,
    includeSettings: true,
    includeSecretVault: extraInputs.includeSecretVault !== false,
    includeClosedTabs: extraInputs.includeClosedTabs !== false,
  });
  const payload={
    app:'url-drawer',schemaVersion:2,kind:'computer-transfer',version,exportedAt:new Date().toISOString(),
    records:all.filter(r=>libraryTypes.includes(r.type)&&!(r.type==='folder'&&r.deletedAt)).map(redactSecrets),
    recovery:all.filter(isRecovery).map(redactSecrets),
    settings,
    ...(extras?.trashedFolders?.length ? { trashedFolders: extras.trashedFolders } : {}),
    ...(extras?.customCategories?.length ? { customCategories: extras.customCategories } : {}),
    ...(extras?.seasonThemeMode ? { seasonThemeMode: extras.seasonThemeMode } : {}),
    ...(extras?.secretVault ? { secretVault: extras.secretVault } : {}),
    ...(extras?.closedTabNote ? { closedTabNote: extras.closedTabNote } : {}),
    ...(extras?.archiveManifest ? { archiveManifest: extras.archiveManifest } : {}),
  };
  const output={...payload,integrity:await digest(payload)};
  await validateMigration(JSON.stringify(output));return output;
}

export async function validateMigration(raw){
  if(typeof raw!=='string'||bytes(raw)>LIMITS.backup)throw new Error('이전 파일은 32MB 이하의 JSON 파일이어야 합니다.');
  let data;try{data=JSON.parse(raw);}catch{throw new Error('올바른 JSON 파일이 아닙니다.');}
  if(data?.app!=='url-drawer'||data.schemaVersion!==2||data.kind!=='computer-transfer'||!Array.isArray(data.recovery)||data.recovery.length>32)throw new Error('컴퓨터 이전용 v2 파일이 아닙니다. 일반 백업은 아래 JSON 불러오기를 이용해주세요.');
  if(typeof data.integrity!=='string'||await digest(payloadOf(data))!==data.integrity)throw new Error('파일 검증에 실패했습니다. 원래 컴퓨터에서 이전 파일을 다시 저장해주세요.');
  const records=validateBackup(JSON.stringify({app:'url-drawer',schemaVersion:1,records:data.records}));
  const ids=new Set(records.map(r=>r.id));
  const byId=new Map(data.records.map(r=>[r.id,r]));
  for(const record of records){
    const info=byId.get(record.id).restoreInfo;
    if(info!==undefined&&record.deletedAt){
      if(record.type!=='group'||!validId(info?.groupId)||!Array.isArray(info.positions)||info.positions.length!==record.tabs.length||info.positions.some((p,i)=>!Number.isInteger(p)||p<0||p>=LIMITS.urls||(i>0&&p<=info.positions[i-1])))throw new Error('삭제한 탭의 복구 위치가 올바르지 않습니다.');
      record.restoreInfo={groupId:info.groupId,positions:[...info.positions]};
    }
  }
  const recovery=[];
  for(const record of data.recovery){
    if(!record||!validId(record.id)||ids.has(record.id)||!isRecovery(record))throw new Error('복구본 ID 또는 종류가 올바르지 않습니다.');
    ids.add(record.id);
    const clean=cleanGroup(record),tabs=record.tabs.map(cleanTab),hash=await fingerprint(tabs);
    if(hash!==record.hash)throw new Error('복구본의 탭 검증에 실패했습니다.');
    if(!Number.isSafeInteger(record.createdAt)||record.createdAt<=0||!Number.isSafeInteger(record.updatedAt)||record.updatedAt<=0)throw new Error('복구본의 저장 시간이 올바르지 않습니다.');
    const deletedAt=record.deletedAt==null?null:Number(record.deletedAt);
    if(deletedAt!==null&&(!Number.isSafeInteger(deletedAt)||deletedAt<=0))throw new Error('복구본의 삭제 시간이 올바르지 않습니다.');
    const next={...clean,tabs,id:record.id,type:record.type,hash,windows:new Set(tabs.map(t=>t.windowOrder)).size,createdAt:record.createdAt,updatedAt:record.updatedAt,...(deletedAt!==null?{deletedAt}:{}),rev:1};
    if(bytes(next)>LIMITS.recovery/2)throw new Error('복구본 한 개는 1.5MB를 넘을 수 없습니다.');
    recovery.push(next);
  }
  if(!data.settings||settingKeys.some(key=>typeof data.settings[key]!=='boolean'))throw new Error('이전할 설정 값이 올바르지 않습니다.');
  if(optionalBooleans.some(key=>Object.hasOwn(data.settings,key)&&typeof data.settings[key]!=='boolean'))throw new Error('이전할 서랍 설정이 올바르지 않습니다.');
  if ((Object.hasOwn(data.settings,'tabDelayMs') && !validTabDelay(data.settings.tabDelayMs))
      || (Object.hasOwn(data.settings,'waitForTabLoad') && typeof data.settings.waitForTabLoad!=='boolean')
      || (Object.hasOwn(data.settings,'openTarget') && !validOpenTarget(data.settings.openTarget))
      || (Object.hasOwn(data.settings,'tabBatch') && !validTabBatch(data.settings.tabBatch))) throw new Error('이전할 탭 열기 설정이 올바르지 않습니다.');
  const settings=Object.fromEntries(settingKeys.map(key=>[key,data.settings[key]]));
  for (const key of [...optionalBooleans,'tabDelayMs','waitForTabLoad','openTarget','tabBatch']) {
    if (Object.hasOwn(data.settings,key)) settings[key]=data.settings[key];
  }
  if(Object.hasOwn(data.settings,'contextMenus'))settings.contextMenus=menuSettings(data.settings.contextMenus);
  if (Object.hasOwn(data.settings, 'backupInterval')) {
    if (!['off','daily','weekly'].includes(data.settings.backupInterval)) throw new Error('이전할 백업 주기가 올바르지 않습니다.');
    settings.backupInterval = data.settings.backupInterval;
  }
  if (Object.hasOwn(data.settings, 'duplicatePolicy')) {
    if (!['skip','keep','newer'].includes(data.settings.duplicatePolicy)) throw new Error('이전할 중복 URL 정책이 올바르지 않습니다.');
    settings.duplicatePolicy = data.settings.duplicatePolicy;
  }
  if (Object.hasOwn(data.settings, 'archiveOptions')) {
    if (data.settings.archiveOptions === null) throw new Error('보관 옵션 형식이 올바르지 않습니다.');
    archiveOptions(null, data.settings.archiveOptions);
    settings.archiveOptions = data.settings.archiveOptions;
  }
  const trashedFolders = Object.hasOwn(data, 'trashedFolders') ? validateTrashedFolders(data.trashedFolders) : [];
  const customCategories = Object.hasOwn(data, 'customCategories') ? validateCustomCategories(data.customCategories) : [];
  let seasonThemeMode = null;
  if (Object.hasOwn(data, 'seasonThemeMode') && data.seasonThemeMode !== null) {
    if (!VALID_THEME_MODES.has(data.seasonThemeMode)) throw new Error('이전할 시즌 테마 설정이 올바르지 않습니다.');
    seasonThemeMode = data.seasonThemeMode;
  }
  const secretVault = Object.hasOwn(data, 'secretVault') ? validateSecretVaultSection(data.secretVault) : null;
  const closedTabNote = Object.hasOwn(data, 'closedTabNote') ? validateClosedTabNoteSection(data.closedTabNote) : null;
  const archiveManifest = Object.hasOwn(data, 'archiveManifest') ? validateArchiveManifest(data.archiveManifest) : null;
  return {
    records,recovery,settings,trashedFolders,customCategories,seasonThemeMode,secretVault,closedTabNote,archiveManifest,
    version:String(data.version||'').slice(0,30),exportedAt:String(data.exportedAt||'').slice(0,60),
  };
}

function mergePlan(incoming,existing){
  const usedIds=new Set(existing.map(r=>r.id)),matched=new Set(),mapping=new Map(),added=[];
  const signature=r=>{
    if(!libraryTypes.includes(r.type)&&!isRecovery(r))return '';
    const clean=r.type==='link'?cleanLink(r):r.type==='folder'?cleanFolder(r):cleanGroup(r);
    const content={...clean,type:r.type,createdAt:r.createdAt,updatedAt:r.updatedAt,deletedAt:Number(r.deletedAt)||null};
    if(r.restoreInfo&&r.deletedAt)content.restoreInfo=r.restoreInfo;
    if(isRecovery(r)){content.hash=r.hash;content.windows=new Set(r.tabs.map(t=>t.windowOrder)).size;}
    return canonical(content);
  };
  const buckets=new Map();
  for(const record of existing){const key=signature(record);if(!buckets.has(key))buckets.set(key,[]);buckets.get(key).push(record);}
  // Restore sources must be mapped before their deleted subsets, including nested subsets.
  const groups=incoming.records.filter(r=>r.type==='group'),groupIds=new Set(groups.map(r=>r.id)),children=new Map(),orderedGroups=[];
  for(const group of groups){
    const parent=group.restoreInfo?.groupId;
    if(!parent||!groupIds.has(parent))orderedGroups.push(group);
    else{if(!children.has(parent))children.set(parent,[]);children.get(parent).push(group);}
  }
  for(let i=0;i<orderedGroups.length;i++)orderedGroups.push(...(children.get(orderedGroups[i].id)||[]));
  if(orderedGroups.length!==groups.length)throw new Error('삭제한 탭의 복구 연결이 순환합니다. 이전 파일을 다시 저장해주세요.');
  const folders = folderHierarchy(incoming.records.filter(r => r.type === 'folder')).map(entry => entry.folder);
  const ordered=[...folders,...orderedGroups,...incoming.records.filter(r=>r.type==='link'),...incoming.recovery];
  for(const original of ordered){
    const record=structuredClone(original);
    if (record.type === 'folder' && record.parentId) {
      const parentId = mapping.get(record.parentId);
      if (parentId) record.parentId = parentId; else delete record.parentId;
    }
    if (record.type === 'link' || record.folderId) record.folderId = mapping.get(record.folderId) || '';
    if(record.restoreInfo){const sourceId=mapping.get(record.restoreInfo.groupId);if(sourceId)record.restoreInfo.groupId=sourceId;else delete record.restoreInfo;}
    const candidates=buckets.get(signature(record))||[];
    const same=candidates.find(r=>r.id===record.id&&!matched.has(r.id))||candidates.find(r=>!matched.has(r.id));
    if(same){matched.add(same.id);mapping.set(original.id,same.id);continue;}
    if(usedIds.has(record.id))record.id=uid();
    usedIds.add(record.id);mapping.set(original.id,record.id);added.push(record);
  }
  return added;
}

export async function importMigration(raw,{apply=false,restoreSettings=false,restoreSecretVault=true,overwriteSecretVault=false,restoreClosedTabs=true,storage=null}={}){
  const incoming=await validateMigration(raw);
  const base=await transaction(apply?'readwrite':'readonly',async db=>{
    const existing=await db.all(),added=mergePlan(incoming,existing);
    const activeRecoveries=[...existing.filter(r=>isRecovery(r)&&!r.deletedAt),...added.filter(r=>isRecovery(r)&&!r.deletedAt)];
    if(activeRecoveries.reduce((total,r)=>total+bytes(r),0)>LIMITS.recovery||recoveryTypes.some(type=>activeRecoveries.filter(r=>r.type===type).length>(type==='recovery.manual'?10:3)))throw new Error('복구본 보관 한도를 넘습니다. 현재 복구본을 먼저 백업·정리해주세요. 기존 복구본은 자동 삭제하지 않습니다.');
    const used=await db.meta('bytes',0),oldSettings=existing.find(r=>r.id==='__settings');
    const settings={...DRAWER_DEFAULTS,...oldSettings?.value,...openingSettings(oldSettings?.value),...incoming.settings,
      archiveOptions:archiveOptions(oldSettings?.value?.archiveOptions, incoming.settings.archiveOptions)};
    const settingRecord={id:'__settings',type:'settings',value:settings,updatedAt:Date.now()};
    const expected=used+added.reduce((sum,r)=>sum+bytes(r),0)+(restoreSettings?bytes(settingRecord)-(oldSettings?bytes(oldSettings):0):0);
    if(expected>LIMITS.data)throw new Error('이전 후 저장 공간이 24MB를 넘습니다. 현재 자료를 백업·정리한 뒤 다시 가져와주세요.');
    if(apply){for(const record of added)await db.put(record);if(restoreSettings)await db.put(settingRecord);}
    return {total:incoming.records.length+incoming.recovery.length,added:added.length,skipped:incoming.records.length+incoming.recovery.length-added.length,counts:{links:incoming.records.filter(r=>r.type==='link').length,groups:incoming.records.filter(r=>r.type==='group').length,folders:incoming.records.filter(r=>r.type==='folder').length,trash:incoming.records.filter(r=>r.deletedAt).length+incoming.recovery.filter(r=>r.deletedAt).length+incoming.trashedFolders.length,recovery:incoming.recovery.filter(r=>!r.deletedAt).length},settings,settingsApplied:!!(apply&&restoreSettings),expected};
  });
  const hasSupplemental = Boolean(
    incoming.trashedFolders.length ||
    incoming.customCategories.length ||
    incoming.seasonThemeMode ||
    incoming.secretVault ||
    incoming.closedTabNote ||
    incoming.archiveManifest
  );
  const extraPayload = hasSupplemental ? {
    version: 1,
    trashedFolders: incoming.trashedFolders,
    customCategories: incoming.customCategories,
    ...(incoming.seasonThemeMode ? { seasonThemeMode: incoming.seasonThemeMode } : {}),
    ...(incoming.secretVault ? { secretVault: incoming.secretVault } : {}),
    ...(incoming.closedTabNote ? { closedTabNote: incoming.closedTabNote } : {}),
    ...(incoming.archiveManifest ? { archiveManifest: incoming.archiveManifest } : {}),
  } : null;
  const extraResult = await importFullExtras(extraPayload, {
    apply,
    restoreSettings,
    restoreSecretVault,
    overwriteSecretVault,
    restoreClosedTabs,
    storage,
  });
  return {
    ...base,
    expected: base.expected + (extraResult.deltaBytes || 0),
    extras: extraResult,
    extrasSummary: summarizeExtras(extraPayload),
  };
}
