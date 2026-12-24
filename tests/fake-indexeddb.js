// Just enough of IndexedDB for the drawer's object stores, indexes, and aborts.
const INDEX_FIELDS = {
  type: ['type'],
  updated: ['updatedAt'],
  urlKey: ['key'],
  view: ['view'],
  viewUpdated: ['view', 'updatedAt'],
  place: ['view', 'folderId', 'updatedAt'],
};
const STORE_NAMES = ['records', 'meta', 'listings', 'terms'];

function compareKeys(a, b) {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
}
function matchesIndex(row, fields, query) {
  if (query == null) return fields.some(field => row[field] !== undefined);
  if (query && (query.type === 'bound' || query.type === 'only')) {
    const key = fields.map(field => row[field]);
    return compareKeys(key, query.lower) >= 0 && compareKeys(key, query.upper) <= 0;
  }
  return fields.length === 1 && row[fields[0]] === query;
}

export function installFakeIndexedDB() {
  const databases = new Map();
  const list = values => ({ contains: name => values.has(name) });
  const blank = () => ({
    records: new Map(), meta: new Map(), listings: new Map(), terms: new Map(),
    stores: new Set(), indexes: new Map(), version: 0,
  });

  class Transaction {
    constructor(db) {
      this.db = db;
      this.state = 'active';
      this.pending = 0;
      this.snapshots = Object.fromEntries(STORE_NAMES.map(name => [name, new Map(db[name])]));
      setTimeout(() => this.commit(), 0);
    }
    objectStore(name) {
      if (!this.db.stores.has(name)) throw new DOMException('missing store', 'NotFoundError');
      return new Store(this, name);
    }
    abort() {
      if (this.state !== 'active') throw new DOMException('finished', 'InvalidStateError');
      this.state = 'aborted';
      this.onabort?.();
    }
    commit() {
      if (this.state !== 'active') return;
      if (this.pending > 0) { setTimeout(() => this.commit(), 0); return; }
      this.state = 'committed';
      for (const name of STORE_NAMES) this.db[name] = this.snapshots[name];
      this.oncomplete?.();
    }
    enqueue(run) {
      const request = {};
      this.pending += 1;
      queueMicrotask(() => {
        this.pending -= 1;
        if (this.state !== 'active') {
          request.error = new DOMException('aborted', 'AbortError');
          request.onerror?.({ preventDefault() {} });
          return;
        }
        try { run(request); }
        catch (error) {
          request.error = error;
          let prevented = false;
          request.onerror?.({ preventDefault() { prevented = true; } });
          if (!prevented && this.state === 'active') this.abort();
        }
      });
      return request;
    }
  }

  class Store {
    constructor(tx, name) {
      this.tx = tx;
      this.name = name;
      this.map = tx.snapshots[name];
      this.keyPath = name === 'meta' ? 'key' : name === 'records' ? 'id' : 'listKey';
      this.indexNames = list(tx.db.indexes.get(name) || new Set());
    }
    get(key) {
      return this.tx.enqueue(request => {
        const value = this.map.get(key);
        request.result = value && structuredClone(value);
        request.onsuccess?.();
      });
    }
    getAll() {
      return this.tx.enqueue(request => {
        request.result = [...this.map.values()].map(value => structuredClone(value));
        request.onsuccess?.();
      });
    }
    put(value) { return this.write(value, true); }
    add(value) { return this.write(value, false); }
    write(value, replace) {
      return this.tx.enqueue(request => {
        const record = structuredClone(value);
        const key = record[this.keyPath];
        if (typeof key !== 'string' || !key) throw new DOMException('missing key', 'DataError');
        if (!replace && this.map.has(key)) throw new DOMException('duplicate', 'ConstraintError');
        this.map.set(key, record);
        request.result = key;
        request.onsuccess?.();
      });
    }
    delete(key) {
      return this.tx.enqueue(request => {
        this.map.delete(key);
        request.onsuccess?.();
      });
    }
    openCursor() {
      return this.cursor([...this.map.values()].sort((a, b) => String(a.id || a.listKey || a.key).localeCompare(String(b.id || b.listKey || b.key))));
    }
    index(name) {
      const fields = INDEX_FIELDS[name];
      if (!fields || !this.tx.db.indexes.get(this.name)?.has(name)) throw new DOMException('missing index', 'NotFoundError');
      const rows = query => [...this.map.values()].filter(row => matchesIndex(row, fields, query));
      return {
        getAll: query => this.tx.enqueue(request => {
          request.result = rows(query).map(value => structuredClone(value));
          request.onsuccess?.();
        }),
        count: query => this.tx.enqueue(request => {
          request.result = rows(query).length;
          request.onsuccess?.();
        }),
        openCursor: (query, direction) => {
          const list = rows(query).sort((a, b) => compareKeys(fields.map(field => a[field]), fields.map(field => b[field])) || String(a.id).localeCompare(String(b.id)));
          if (direction === 'prev') list.reverse();
          return this.cursor(list);
        },
      };
    }
    cursor(list) {
      const request = {};
      this.tx.pending += 1;
      queueMicrotask(() => {
        this.tx.pending -= 1;
        if (this.tx.state !== 'active') { request.onerror?.({ preventDefault() {} }); return; }
        const rows = list.map(row => structuredClone(row));
        let index = 0;
        const step = () => {
          const value = rows[index];
          request.result = value ? {
            value,
            continue() { index += 1; step(); },
            advance(count) { index += count; step(); },
          } : null;
          request.onsuccess?.();
        };
        step();
      });
      return request;
    }
  }

  function connection(db) {
    const wrapper = {
      objectStoreNames: list(db.stores),
      close() { this.closed = true; this.onclose?.(); },
      transaction() {
        if (this.closed) throw new DOMException('closed', 'InvalidStateError');
        return new Transaction(db);
      },
      createObjectStore(name) {
        db.stores.add(name);
        if (!db.indexes.has(name)) db.indexes.set(name, new Set());
        this.objectStoreNames = list(db.stores);
        const created = {
          indexNames: list(db.indexes.get(name)),
          createIndex: index => { db.indexes.get(name).add(index); created.indexNames = list(db.indexes.get(name)); },
        };
        return created;
      },
    };
    return wrapper;
  }

  globalThis.IDBKeyRange = {
    only(value) {
      const key = Array.isArray(value) ? value : [value];
      return { type: 'only', lower: key, upper: key };
    },
    bound(lower, upper) { return { type: 'bound', lower, upper }; },
  };
  globalThis.indexedDB = {
    open(name) {
      const request = {};
      queueMicrotask(() => {
        const created = !databases.has(name);
        const db = databases.get(name) || blank();
        databases.set(name, db);
        request.result = connection(db);
        if (created) {
          db.version = 3;
          request.onupgradeneeded?.();
        }
        request.onsuccess?.();
      });
      return request;
    },
  };
}
