import { transaction } from './database.js';
import { roomForImport } from './data-protect.js';
import { cleanGroup, cleanLink } from './core.js';

function nextRecord(existing, incoming) {
  const clean = incoming.type === 'link' ? cleanLink(incoming) : incoming.type === 'group' ? cleanGroup(incoming) : { ...incoming };
  return {
    ...existing, ...clean, id: existing.id, type: existing.type, createdAt: existing.createdAt,
    rev: (existing.rev || 0) + 1, updatedAt: Date.now(), deletedAt: existing.deletedAt || null,
  };
}

export async function storeUndo(db, kind, before) {
  if (!before.length) return;
  const after = {};
  for (const saved of before) {
    const current = await db.get(saved.id);
    after[saved.id] = current
      ? { removed: false, rev: current.rev ?? null, updatedAt: current.updatedAt ?? null }
      : { removed: true };
  }
  await db.setMeta('protectUndo', { kind, at: Date.now(), before, after });
}

export async function undoLastProtect() {
  return transaction('readwrite', async db => {
    const undo = await db.meta('protectUndo');
    if (!undo?.before?.length || !undo.after) throw new Error('되돌릴 대량 작업이 없습니다.');
    for (const saved of undo.before) {
      const expect = undo.after[saved.id];
      const current = await db.get(saved.id);
      if (!expect) throw new Error('되돌릴 기록이 완전하지 않습니다. 기존 자료는 그대로 두었습니다.');
      if (expect.removed) {
        if (current) throw new Error('이 작업 뒤에 같은 항목이 다시 생겼습니다. 덮어쓰지 않았습니다.');
      } else if (!current || (expect.rev != null && current.rev !== expect.rev) || current.updatedAt !== expect.updatedAt) {
        throw new Error('이 작업 뒤에 수정된 항목이 있습니다. 덮어쓰지 않았습니다.');
      }
    }
    for (const saved of undo.before) await db.put(saved);
    await db.setMeta('protectUndo', null);
    return { kind: undo.kind, count: undo.before.length };
  });
}

export async function trashMany(items) {
  if (!Array.isArray(items) || !items.length || items.length > 1000 || new Set(items.map(item => item.id)).size !== items.length) throw new Error('휴지통으로 옮길 항목을 다시 선택하세요.');
  return transaction('readwrite', async db => {
    const before = [];
    const now = Date.now();
    for (const item of items) {
      const record = await db.get(item.id);
      if (!record || !['link', 'group'].includes(record.type) || record.deletedAt) throw new Error('이미 휴지통에 있거나 없는 항목이 있습니다. 목록을 새로고침하세요.');
      if (item.rev !== undefined && item.rev !== record.rev) throw new Error('다른 화면에서 수정한 항목이 있습니다. 덮어쓰지 않았습니다.');
      before.push(structuredClone(record));
      await db.put({ ...record, deletedAt: now, rev: record.rev + 1, updatedAt: now });
    }
    await storeUndo(db, 'trash', before);
    return { count: before.length };
  });
}

export async function restoreMany(items) {
  if (!Array.isArray(items) || !items.length || items.length > 1000 || new Set(items.map(item => item.id)).size !== items.length) throw new Error('복원할 항목을 다시 선택하세요.');
  return transaction('readwrite', async db => {
    const now = Date.now();
    let count = 0;
    for (const item of items) {
      const record = await db.get(item.id);
      if (!record || !['link', 'group'].includes(record.type) || !record.deletedAt) throw new Error('휴지통 항목이 변경되었습니다. 다시 확인해주세요.');
      if (item.rev !== undefined && item.rev !== record.rev) throw new Error('다른 화면에서 수정한 항목이 있습니다. 덮어쓰지 않았습니다.');
      if (record.folderId) {
        const folder = await db.get(record.folderId);
        if (folder?.type !== 'folder' || folder.deletedAt) record.folderId = '';
      }
      record.deletedAt = null; record.rev++; record.updatedAt = now;
      await db.put(record); count++;
    }
    return { count };
  });
}

export async function applyLibraryPlan(plan, used) {
  roomForImport(used, plan.delta);
  return transaction('readwrite', async db => {
    const freshUsed = await db.meta('bytes', 0);
    roomForImport(freshUsed, plan.delta);
    const written = [];
    const before = [];
    for (const update of plan.updates) {
      const current = await db.get(update.before.id);
      if (!current || current.rev !== update.before.rev || current.updatedAt !== update.before.updatedAt) throw new Error('다른 화면에서 수정한 항목이 있습니다. 가져오기를 취소하고 기존 자료는 그대로 두었습니다.');
      before.push(structuredClone(current));
      written.push(nextRecord(current, update.incoming));
    }
    for (const record of written) await db.put(record);
    for (const record of plan.added) await db.put(record);
    if (before.length) await storeUndo(db, 'import', before);
    return { added: plan.added.length, updated: written.length, skipped: plan.skipped };
  });
}
