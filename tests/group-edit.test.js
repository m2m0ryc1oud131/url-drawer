import test from 'node:test';
import assert from 'node:assert/strict';
import { groupTabIndices, tabDropOrder } from '../src/core.js';
import { duplicateKey, duplicatePlan, filterNewTabs, mergeGroupTabs, moveSelection, moveSelectionStep, selectIndices } from '../src/group-edit.js';

const tabs = [
  { url: 'https://example.com/a?x=1#top', title: 'A' },
  { url: 'https://example.com/a?x=1', title: 'A query' },
  { url: 'https://example.com/a?x=2#top', title: 'A other' },
  { url: 'https://example.com/b', title: 'B' },
  { url: 'https://example.com/a?x=1#top', title: 'A again' }
];

test('selection stays inside the visible search order', () => {
  const visible = groupTabIndices(tabs, 'b');
  assert.deepEqual(visible, [3]);
  const ranged = selectIndices(visible, new Set([0, 1]), 3, { range: true, anchor: 0 });
  assert.deepEqual([...ranged.selected], [3]);
  assert.equal(ranged.anchor, 3);
  const all = new Set(visible);
  assert.equal(all.has(0), false);
  const toggled = selectIndices([0, 1, 2, 3, 4], new Set([1]), 3, { additive: true, anchor: 1 });
  assert.deepEqual([...toggled.selected].sort(), [1, 3]);
  const span = selectIndices([0, 2, 4], new Set(), 4, { range: true, anchor: 0 });
  assert.deepEqual([...span.selected], [0, 2, 4]);
});

test('moving several tabs keeps their order and matches a single drag', () => {
  assert.deepEqual(moveSelection(4, [0], 2), tabDropOrder(4, 0, 2));
  assert.deepEqual(moveSelection(4, [3], 0), tabDropOrder(4, 3, 0));
  assert.deepEqual(moveSelection(4, [1], 1), [0, 1, 2, 3]);
  assert.deepEqual(moveSelection(5, [0, 2], 5), [1, 3, 4, 0, 2]);
  assert.deepEqual(moveSelection(5, [1, 3], 0), [1, 3, 0, 2, 4]);
});

test('moveSelectionStep moves multiple selected items together for top, up, down, and bottom', () => {
  assert.deepEqual(moveSelectionStep(5, [2, 4], 'top'), [2, 4, 0, 1, 3]);
  assert.deepEqual(moveSelectionStep(5, [0, 2], 'bottom'), [1, 3, 4, 0, 2]);
  assert.deepEqual(moveSelectionStep(5, [2, 3], 'up'), [0, 2, 3, 1, 4]);
  assert.deepEqual(moveSelectionStep(5, [2, 4], 'up'), [0, 2, 1, 4, 3]);
  assert.deepEqual(moveSelectionStep(5, [0, 1], 'up'), [0, 1, 2, 3, 4]);
  assert.deepEqual(moveSelectionStep(5, [0, 2], 'up'), [0, 2, 1, 3, 4]);
  assert.deepEqual(moveSelectionStep(5, [1, 2], 'down'), [0, 3, 1, 2, 4]);
  assert.deepEqual(moveSelectionStep(5, [0, 2], 'down'), [1, 0, 3, 2, 4]);
  assert.deepEqual(moveSelectionStep(5, [3, 4], 'down'), [0, 1, 2, 3, 4]);
  assert.deepEqual(moveSelectionStep(5, [2, 4], 'down'), [0, 1, 3, 2, 4]);
});

test('duplicate rules do not rewrite stored URLs', () => {
  assert.equal(duplicateKey(tabs[0].url, 'exact'), tabs[0].url);
  assert.equal(duplicateKey(tabs[0].url, 'ignore-hash'), 'https://example.com/a?x=1');
  assert.equal(duplicateKey(tabs[0].url, 'ignore-search'), 'https://example.com/a#top');
  assert.equal(duplicateKey(tabs[0].url, 'ignore-both'), 'https://example.com/a');
  const exact = duplicatePlan(tabs, 'exact');
  assert.deepEqual(exact.remove, [4]);
  assert.equal(tabs[0].url.includes('?'), true);
  assert.equal(tabs[0].url.includes('#'), true);
  const visible = groupTabIndices(tabs, 'again');
  const searched = duplicatePlan(tabs, 'exact', visible);
  assert.deepEqual(searched.remove, []);
  const loose = duplicatePlan(tabs, 'ignore-both');
  assert.deepEqual(loose.remove, [1, 2, 4]);
});

test('copy and merge keep the earlier URL text and later unique links', () => {
  const incoming = [{ url: 'https://example.com/a?x=1#top', title: 'dup' }, { url: 'https://example.com/c?y=1', title: 'C' }];
  const exact = filterNewTabs(tabs, incoming, 'exact');
  assert.equal(exact.skipped, 1);
  assert.equal(exact.tabs[0].url, 'https://example.com/c?y=1');
  const hashed = filterNewTabs([tabs[0]], [{ url: 'https://example.com/a?x=1#other', title: 'hash' }], 'ignore-hash');
  assert.equal(hashed.skipped, 1);
  const kept = filterNewTabs([tabs[0]], [{ url: 'https://example.com/a?x=1#other', title: 'hash' }], 'exact');
  assert.equal(kept.tabs[0].url, 'https://example.com/a?x=1#other');
  const merged = mergeGroupTabs([
    { id: 'a', tabs: [tabs[0], tabs[3]] },
    { id: 'b', tabs: [tabs[4], { url: 'https://example.com/c', title: 'C' }] }
  ], 'a', 'exact');
  assert.deepEqual(merged.tabs.map(tab => tab.url), [tabs[0].url, tabs[3].url, 'https://example.com/c']);
  assert.equal(merged.skipped, 1);
});
