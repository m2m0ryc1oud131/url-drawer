// Tab-list edits that stay pure: selection, order, and duplicate comparison.
// Duplicate keys never rewrite the stored URL. Query and fragment stay unless the user picks a looser rule.

export const DUPLICATE_MODES = Object.freeze({
  exact: '주소 전체',
  'ignore-hash': '# 뒤만 무시',
  'ignore-search': '? 뒤만 무시',
  'ignore-both': '? 와 # 모두 무시'
});

export function duplicateKey(url, mode = 'exact') {
  let parsed;
  try { parsed = new URL(url); } catch { return String(url || ''); }
  if (mode === 'exact') return parsed.href;
  if (mode === 'ignore-hash') { parsed.hash = ''; return parsed.href; }
  if (mode === 'ignore-search') { parsed.search = ''; return parsed.href; }
  if (mode === 'ignore-both') { parsed.search = ''; parsed.hash = ''; return parsed.href; }
  throw new Error('중복 판단 기준을 선택하세요.');
}

export function selectIndices(visible, selected, index, { additive = false, range = false, anchor = null } = {}) {
  if (!visible.includes(index)) return { selected: new Set(selected), anchor };
  if (range) {
    const end = visible.indexOf(index);
    const start = visible.includes(anchor) ? visible.indexOf(anchor) : end;
    const next = additive ? new Set(selected) : new Set();
    const [from, to] = start < end ? [start, end] : [end, start];
    for (let i = from; i <= to; i++) next.add(visible[i]);
    return { selected: next, anchor: visible[start] };
  }
  if (additive) {
    const next = new Set(selected);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    return { selected: next, anchor: index };
  }
  return { selected: new Set([index]), anchor: index };
}

// slot is the gap in the original list, same as a drag drop index.
export function moveSelection(length, moving, slot) {
  const ordered = [...new Set(moving)].sort((a, b) => a - b);
  if (!ordered.length || ordered.some(i => !Number.isInteger(i) || i < 0 || i >= length)) throw new Error('옮길 탭을 다시 선택하세요.');
  if (!Number.isInteger(slot) || slot < 0 || slot > length) throw new Error('놓을 위치가 올바르지 않습니다.');
  const taken = new Set(ordered);
  const rest = [];
  for (let i = 0; i < length; i++) if (!taken.has(i)) rest.push(i);
  let insertAt = 0;
  for (let i = 0; i < slot; i++) if (!taken.has(i)) insertAt++;
  return [...rest.slice(0, insertAt), ...ordered, ...rest.slice(insertAt)];
}

/**
 * Moves one or more selected indices by a named step (`top`, `up`, `down`, `bottom`)
 * while preserving the relative order of all selected items.
 *
 * @param {number} length
 * @param {Array<number>} moving
 * @param {'top' | 'up' | 'down' | 'bottom'} direction
 * @returns {Array<number>}
 */
export function moveSelectionStep(length, moving, direction) {
  const ordered = [...new Set(moving)].sort((a, b) => a - b);
  if (!ordered.length || ordered.some(i => !Number.isInteger(i) || i < 0 || i >= length)) {
    throw new Error('옮길 항목을 다시 선택하세요.');
  }
  if (direction === 'top') return moveSelection(length, ordered, 0);
  if (direction === 'bottom') return moveSelection(length, ordered, length);
  const result = Array.from({ length }, (_, i) => i);
  const selected = new Set(ordered);
  if (direction === 'up') {
    for (let i = 1; i < length; i++) {
      if (selected.has(result[i]) && !selected.has(result[i - 1])) {
        [result[i - 1], result[i]] = [result[i], result[i - 1]];
      }
    }
    return result;
  }
  if (direction === 'down') {
    for (let i = length - 2; i >= 0; i--) {
      if (selected.has(result[i]) && !selected.has(result[i + 1])) {
        [result[i + 1], result[i]] = [result[i], result[i + 1]];
      }
    }
    return result;
  }
  throw new Error('이동 방향을 선택하세요.');
}

export function duplicatePlan(tabs, mode, visible = null) {
  const indices = visible || tabs.map((_, index) => index);
  const seen = new Map();
  const groups = [];
  const remove = [];
  for (const index of indices) {
    const key = duplicateKey(tabs[index].url, mode);
    if (!seen.has(key)) {
      const group = { key, indices: [index] };
      seen.set(key, group);
      groups.push(group);
    } else {
      seen.get(key).indices.push(index);
      remove.push(index);
    }
  }
  return { groups: groups.filter(group => group.indices.length > 1), remove };
}

export function filterNewTabs(existing, incoming, mode = 'exact') {
  if (mode === 'keep') return { tabs: incoming.slice(), skipped: 0 };
  const seen = new Set(existing.map(tab => duplicateKey(tab.url, mode)));
  const tabs = [];
  let skipped = 0;
  for (const tab of incoming) {
    const key = duplicateKey(tab.url, mode);
    if (seen.has(key)) { skipped++; continue; }
    seen.add(key);
    tabs.push(tab);
  }
  return { tabs, skipped };
}

export function mergeGroupTabs(groups, destinationId, mode = 'keep') {
  const destination = groups.find(group => group.id === destinationId);
  if (!destination) throw new Error('합칠 묶음을 선택하세요.');
  const sources = groups.filter(group => group.id !== destinationId);
  if (!sources.length) throw new Error('합칠 다른 묶음을 선택하세요.');
  const { tabs: added, skipped } = filterNewTabs(destination.tabs, sources.flatMap(source => source.tabs), mode);
  const tabs = destination.tabs.concat(added);
  return { tabs, skipped, destination, sources };
}
