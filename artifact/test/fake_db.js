/* 테스트용 가짜 앱 저장소 (claude.use('db')와 같은 모양) */
'use strict';
function makeDb() {
  const docs = new Map();          // path → body
  const subs = new Set();
  let n = 0;
  const clone = x => JSON.parse(JSON.stringify(x));
  const meta = { fromCache: false, hasPendingWrites: false };
  const snapDoc = (path, body) => ({ id: path.split('/').pop(), exists: body !== undefined, data: () => (body === undefined ? undefined : clone(body)), metadata: meta });
  const notify = () => setTimeout(() => subs.forEach(s => s.fire()), 0);
  function match(body, filters) {
    return filters.every(([f, op, v]) => {
      const x = body[f];
      if (op === '==') return x === v;
      if (op === '>=') return x !== undefined && x >= v;
      if (op === '<=') return x !== undefined && x <= v;
      if (op === 'in') return v.includes(x);
      throw new Error('op ' + op);
    });
  }
  function query(coll, filters) {
    const run = () => {
      const out = [];
      docs.forEach((body, path) => {
        const parts = path.split('/');
        if (parts.slice(0, -1).join('/') === coll && match(body, filters)) out.push(snapDoc(path, body));
      });
      out.sort((a, b) => (a.id < b.id ? -1 : 1));
      return { docs: out, size: out.length, empty: !out.length, metadata: meta, docChanges: () => [] };
    };
    return {
      where: (f, op, v) => query(coll, filters.concat([[f, op, v]])),
      orderBy: () => query(coll, filters), limit: () => query(coll, filters),
      get: async () => run(),
      onSnapshot(next) { const s = { fire: () => next(run()) }; subs.add(s); setTimeout(s.fire, 0); return () => subs.delete(s); }
    };
  }
  function doc(path) {
    return {
      id: path.split('/').pop(), path,
      get: async () => snapDoc(path, docs.get(path)),
      set: async body => { docs.set(path, clone(body)); notify(); },
      update: async body => {
        if (!docs.has(path)) throw { code: 'invalid_argument', message: 'missing ' + path };
        docs.set(path, Object.assign(docs.get(path), clone(body))); notify();
      },
      delete: async () => { docs.delete(path); notify(); },
      onSnapshot(next) { const s = { fire: () => next(snapDoc(path, docs.get(path))) }; subs.add(s); setTimeout(s.fire, 0); return () => subs.delete(s); },
      collection: p => coll(path + '/' + p)
    };
  }
  function coll(path) {
    return Object.assign(query(path, []), { path, doc: id => doc(path + '/' + (id || ('auto' + String(++n).padStart(6, '0')))),
      add: async body => { const d = doc(path + '/auto' + String(++n).padStart(6, '0')); await d.set(body); return d; } });
  }
  return { db: { doc, collection: coll }, docs };
}
if (typeof module !== 'undefined') module.exports = { makeDb };
