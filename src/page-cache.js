export function createPageCache(limit = 8) {
  const map = new Map();
  return {
    get size() { return map.size; },
    get(key) {
      if (!map.has(key)) return undefined;
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key, value) {
      if (map.has(key)) map.delete(key);
      map.set(key, value);
      while (map.size > limit) map.delete(map.keys().next().value);
    },
    clear() { map.clear(); },
  };
}

export function catalogCacheKey(options = {}) {
  return [
    options.view || 'inbox',
    Math.max(0, Number(options.page) || 0),
    String(options.q || '').trim().toLocaleLowerCase(),
    options.folderId || '',
    typeof options.category === 'string' ? options.category : '',
  ].join('\0');
}
