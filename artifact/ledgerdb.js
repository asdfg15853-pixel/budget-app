/* ── 가계부 저장소 (앱 저장소 = 원본) ──
 * 입력·내역·고정비·예산은 이 앱의 저장소(db)에 바로 써서 빨라요. 구글 시트에는 뒤에서 그대로 옮겨 적어요.
 *
 * 문서 구조 (Claude가 내역을 넣을 때도 이 모양으로)
 *   tx/<id>      {d:'YYYY-MM-DD', ym:'YYYY-MM', c:카테고리, n:내용, a:금액, p:결제수단, rc:현금영수증, m:메모,
 *                 ff:매달 등록 여부, pend:확인할 결제 여부, o:같은 날 순서(작을수록 먼저)}
 *   fixed/<id>   {n, c, a, p, d:결제일, s:'YYYY-MM' 시작월, e:'YYYY-MM'|'' 종료월, stop, v:금액 변동, memo, kw, src:등록한 tx id, o}
 *   config/app   {cats:[{name,kind,fixed,desc}], pays:[{name,type}], budget, card:{payday,min,period,cutday,cutoff}, holidays:[YYYY-MM-DD]}
 *   config/sync  {changedAt, syncedAt}  — changedAt이 더 크면 앱이 열릴 때 시트로 옮겨 적어요
 */
const LDB = (() => {
  const pad = n => (n < 10 ? '0' : '') + n;
  const fmt = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const nowYmd = () => fmt(new Date());
  const curYm = () => nowYmd().slice(0, 7);
  function ymShift(ym, k) { const d = new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + k, 1); return d.getFullYear() + '-' + pad(d.getMonth() + 1); }
  const lastDay = ym => new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0).getDate();
  const parse = s => new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  const shortToday = () => { const d = new Date(); return (d.getMonth() + 1) + '/' + d.getDate(); };
  const trim = s => String(s || '').trim();
  const won = n => { const v = Math.round(Number(n) || 0); return (v < 0 ? '-' : '') + String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '원'; };
  const fail = m => new Error(m);
  const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const pendOf = (c, m) => !c || String(m || '').indexOf('확인 필요') >= 0;

  let db = null, onChange = () => {};
  const st = { cfg: undefined, cfgDef: false, fixed: null, live: null, pend: null, sync: null, months: new Map(), liveFrom: '', err: null };
  let readyRes, readyP = new Promise(r => { readyRes = r; });
  const dataOf = d => Object.assign({ id: d.id }, d.data());

  function checkReady() { if (st.cfg !== undefined && st.fixed && st.live && st.pend) readyRes(); }
  function init(ns, cb) {
    db = ns;
    if (cb) onChange = cb;
    st.liveFrom = ymShift(curYm(), -1);
    const err = e => { st.err = e; onChange('error', e); };
    db.doc('config/app').onSnapshot(s => {
      st.cfg = s.exists ? s.data() : null;
      if (!s.metadata.fromCache) st.cfgDef = true;
      checkReady(); onChange('cfg');
    }, err);
    db.doc('config/sync').onSnapshot(s => { st.sync = s.exists ? s.data() : {}; }, err);
    db.collection('fixed').onSnapshot(q => { st.fixed = q.docs.map(dataOf); checkReady(); onChange('fixed'); }, err);
    db.collection('tx').where('ym', '>=', st.liveFrom).onSnapshot(q => { st.live = q.docs.map(dataOf); checkReady(); onChange('tx'); }, err);
    db.collection('tx').where('pend', '==', true).onSnapshot(q => { st.pend = q.docs.map(dataOf); checkReady(); onChange('pend'); }, err);
  }
  const wait = ms => new Promise(r => setTimeout(r, ms));
  async function ready(ms = 15000) {
    const t = wait(ms).then(() => { throw Object.assign(fail('앱 저장소가 응답하지 않아요'), { code: st.err ? st.err.code : 'unavailable' }); });
    await Promise.race([readyP, t]);
  }
  // 처음 연 거라서 시트에서 가져와야 하는지 (저장소가 확실히 답한 뒤에만 판단해요)
  async function needsImport() {
    for (let i = 0; i < 40 && !st.cfgDef; i++) await wait(250);
    return st.cfgDef && st.cfg === null;
  }

  /* ── 설정에서 오는 것 ── */
  const cfg = () => st.cfg || { cats: [], pays: [], budget: 0, card: {}, holidays: [] };
  const catOf = c => (cfg().cats || []).find(x => x.name === c) || {};
  const kind = c => catOf(c).kind || '';
  const payType = p => ((cfg().pays || []).find(x => x.name === p) || {}).type || '';
  function cardDue(d, pt, g) {
    const k = cfg().card || {};
    if (pt !== '신용' || g !== '지출' || !k.payday) return '';
    const day = +d.slice(8, 10), cut = Number(k.cutday) || 31, off = Number(k.cutoff) || 0;
    return fmt(new Date(+d.slice(0, 4), +d.slice(5, 7) - 1 + (day <= cut ? 0 : 1) - off, Number(k.payday)));
  }
  // 수입(급여 등)은 결제일이 주말·공휴일이면 직전 영업일 (시트의 WORKDAY와 같아요)
  function prevWorkday(ds) {
    const hol = new Set(cfg().holidays || []);
    let d = parse(ds);
    while (d.getDay() === 0 || d.getDay() === 6 || hol.has(fmt(d))) d = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
    return fmt(d);
  }
  function dueOf(f, ym) {
    const ds = ym + '-' + pad(Math.min(Number(f.d) || 1, lastDay(ym)));
    return kind(f.c) === '수입' ? prevWorkday(ds) : ds;
  }
  const usable = f => trim(f.n) && f.stop !== true && typeof f.a === 'number' && Number(f.d) >= 1 && !!f.s;

  /* ── 읽기 ── */
  async function monthTx(ym) {
    if (ym >= st.liveFrom) return st.live.filter(t => t.ym === ym);
    if (st.months.has(ym)) return st.months.get(ym);
    const q = await db.collection('tx').where('ym', '==', ym).get();
    const rows = q.docs.map(dataOf);
    st.months.set(ym, rows);
    return rows;
  }
  const dropMonth = ym => { if (ym) st.months.delete(ym); };
  function autoRows(ym, real) {
    const t = nowYmd();
    if (ym > curYm()) return [];
    const names = new Set(real.map(r => trim(r.n)));
    const out = [];
    (st.fixed || []).forEach(f => {
      if (!usable(f) || ym < f.s || (f.e && ym > f.e)) return;
      const ds = dueOf(f, ym);
      if (ds > t || names.has(trim(f.n))) return;
      out.push({ id: '', d: ds, c: f.c || '', n: trim(f.n), a: f.a, p: f.p || '', rc: false, m: '고정지출 자동', ff: false, o: 0 });
    });
    return out;
  }
  function rowOut(t, isFx) {
    const g = kind(t.c), pt = t.p ? payType(t.p) : '';
    return { r: isFx ? 0 : t.id, d: t.d, c: t.c || '', n: t.n || '', a: Number(t.a) || 0, p: t.p || '', rc: t.rc === true, m: t.m || '',
             g, fv: catOf(t.c).fixed || '', pt, due: cardDue(t.d, pt, g), fx: isFx, ff: t.ff === true, o: Number(t.o) || 0 };
  }
  const byNew = (p, q) => (p.d < q.d ? 1 : p.d > q.d ? -1 : (q.o - p.o));
  async function ledger(month) {
    const ym = /^\d{4}-\d{2}$/.test(String(month || '')) ? String(month) : curYm();
    const prev = ymShift(ym, -1);
    const cur = await monthTx(ym), pv = await monthTx(prev);
    const rows = cur.filter(t => isYmd(t.d)).map(t => rowOut(t, false)).concat(autoRows(ym, cur).map(t => rowOut(t, true)));
    rows.sort(byNew);
    const prevCat = {};
    pv.filter(t => isYmd(t.d)).map(t => rowOut(t, false)).concat(autoRows(prev, pv).map(t => rowOut(t, true)))
      .forEach(r => { if (r.g === '지출') prevCat[r.c] = (prevCat[r.c] || 0) + r.a; });
    return { month: ym, rows, prevCat };
  }
  function fixedStatus(f, curRows) {
    if (f.stop === true) return '중지';
    if (typeof f.a !== 'number' || !(Number(f.d) >= 1) || !f.s) return '금액·결제일·시작월 입력';
    const cur = curYm();
    if (cur < f.s) return '시작 전';
    if (f.e && cur > f.e) return '종료';
    if (curRows.some(t => trim(t.n) === trim(f.n))) return '가계부 값 사용';
    const dd = dueOf(f, cur), md = Number(dd.slice(5, 7)) + '/' + Number(dd.slice(8));
    return dd <= nowYmd() ? '✓ ' + md + ' 반영' : '예정 ' + md;
  }
  function fixedList() {
    const cur = curYm(), curRows = (st.live || []).filter(t => t.ym === cur), out = [];
    (st.fixed || []).forEach(f => {
      const n = trim(f.n);
      if (!n || (f.e && f.e < cur)) return;
      out.push({ i: f.id, n, c: f.c || '', a: Number(f.a) || 0, p: f.p || '', d: Number(f.d) || 0, s: f.s || '', e: f.e || '',
                 stop: f.stop === true, k: kind(f.c), st: fixedStatus(f, curRows), v: f.v === true });
    });
    out.sort((p, q) => (p.k === q.k ? p.d - q.d : p.k === '지출' ? -1 : q.k === '지출' ? 1 : 0));
    return out;
  }
  function budgetOf(ym, rows, amount) {
    let living = 0, fixedSpent = 0;
    rows.forEach(r => { if (r.g !== '지출') return; if (r.fx || r.fv === '고정') fixedSpent += r.a; else living += r.a; });
    return { month: ym, amount: Number(amount) || 0, living, fixedSpent };
  }
  async function boot(b) {
    await ready();
    const c = cfg();
    const pending = (st.pend || []).filter(t => isYmd(t.d))
      .sort((p, q) => (p.d < q.d ? -1 : p.d > q.d ? 1 : (Number(p.o) || 0) - (Number(q.o) || 0)))
      .map(t => ({ r: t.id, d: t.d, n: t.n || '', a: Number(t.a) || 0, p: t.p || '', m: t.m || '',
                   guess: (String(t.m || '').match(/\(([^()?]+)\?\)/) || [])[1] || '', pg: SB.isPg(t.n) }));
    const L = await ledger(b.month);
    const curL = L.month === curYm() ? L : await ledger(curYm());
    const k = c.card || {};
    return { ok: true, today: nowYmd(), cats: c.cats || [], pays: c.pays || [], card: { payday: k.payday, min: k.min, period: k.period },
             pending, ledger: L, fixed: fixedList(), budget: budgetOf(curYm(), curL.rows, c.budget) };
  }

  /* ── 쓰기 ── */
  function validate(c, p) {
    const C = cfg();
    if (c && !(C.cats || []).some(x => x.name === c)) throw fail('없는 카테고리예요: ' + c);
    if (p && !(C.pays || []).some(x => x.name === p)) throw fail('없는 결제수단이에요: ' + p);
  }
  async function getTx(id) {
    id = String(id || '');
    if (!id) throw fail('줄 번호가 없어요');
    const hit = (st.live || []).find(t => t.id === id) || (st.pend || []).find(t => t.id === id);
    if (hit) return hit;
    for (const rows of st.months.values()) { const x = rows.find(t => t.id === id); if (x) return x; }
    const s = await db.doc('tx/' + id).get();
    return s.exists ? dataOf(s) : null;
  }
  async function checkTx(id, check) {
    const t = await getTx(id);
    if (!t) throw fail('그 내역이 없어요. 새로고침해 주세요');
    if (check && ((check.d && check.d !== t.d) || (check.a !== undefined && Number(check.a) !== Number(t.a)))) {
      throw fail('내역이 그새 바뀌었어요. 새로고침한 뒤 다시 해 주세요');
    }
    return t;
  }
  function bodyOf(t) { const b = Object.assign({}, t); delete b.id; return b; }

  // 금액 변동 고정비: 실제 금액이 들어오면 그 금액을 다음 달 예상 금액으로 써요
  async function learnVarFixed(name, amount, d) {
    name = trim(name);
    const a = Math.abs(Number(amount) || 0);
    if (!name || !a || !isYmd(d)) return '';
    const cur = curYm();
    if (d.slice(0, 7) < ymShift(cur, -1)) return '';
    const f = (st.fixed || []).find(x => trim(x.n) === name && x.v === true && !(x.e && x.e < cur));
    if (!f || Number(f.a) === a) return '';
    await db.doc('fixed/' + f.id).update({ a });
    return name;
  }
  async function syncFixedName(oldName, newName, newCat) {
    oldName = trim(oldName); newName = trim(newName);
    if (!oldName || !newName) return '';
    const cur = curYm(), alive = x => !(x.e && x.e < cur), fx = st.fixed || [];
    const f = fx.find(x => trim(x.n) === oldName && alive(x));
    if (!f) return '';
    if (newName !== oldName && fx.some(x => x.id !== f.id && trim(x.n) === newName && alive(x))) return '';
    const upd = {};
    if (newName !== oldName) { upd.n = newName; if (trim(f.kw) === oldName) upd.kw = newName; }
    if (newCat) upd.c = newCat;
    if (Object.keys(upd).length) await db.doc('fixed/' + f.id).update(upd);
    return newName;
  }

  async function add(b) {
    await ready();
    const amt = Number(b.a);
    if (!isFinite(amt) || amt === 0) throw fail('금액을 넣어 주세요');
    if (!isYmd(b.d)) throw fail('날짜 형식이 맞지 않아요: ' + b.d);
    validate(b.c, b.p);
    const t = { d: b.d, ym: b.d.slice(0, 7), c: b.c || '', n: trim(b.n), a: amt, p: b.p || '', rc: !!b.rc, m: trim(b.m) || '앱 입력', ff: false, o: Date.now() };
    t.pend = pendOf(t.c, t.m);
    const ref = db.collection('tx').doc();
    await ref.set(t);
    dropMonth(t.ym);
    let learned = '';
    try { learned = await learnVarFixed(t.n, amt, t.d); } catch (e) { /* 저장은 됐으니 그대로 */ }
    touch();
    return { ok: true, row: ref.id, message: (t.c || '미분류') + ' ' + won(amt) + ' 저장했어요' + (learned ? ' · 다음 달 예상 금액도 바꿨어요' : '') };
  }

  async function update(b) {
    await ready();
    const t = await checkTx(b.r, b.check);
    const f = b.f || {};
    validate(f.c || '', f.p || '');
    const nv = bodyOf(t);
    if (f.d !== undefined) { if (!isYmd(f.d)) throw fail('날짜 형식이 맞지 않아요: ' + f.d); nv.d = f.d; nv.ym = f.d.slice(0, 7); }
    if (f.c !== undefined) nv.c = f.c;
    if (f.n !== undefined) nv.n = String(f.n);
    if (f.a !== undefined) nv.a = Number(f.a);
    if (f.p !== undefined) nv.p = f.p;
    if (f.rc !== undefined) nv.rc = !!f.rc;
    if (f.m !== undefined) nv.m = String(f.m);
    if (!isFinite(Number(nv.a)) || Number(nv.a) === 0) throw fail('금액이 맞지 않아요');
    // 카테고리를 고르면(같은 걸 다시 골라도) '확인 필요' 표시를 지워서 확인할 결제 목록에서 빠지게 해요
    if (f.c && f.m === undefined && String(t.m || '').indexOf('확인 필요') >= 0) nv.m = String(t.m).replace(/\s*\(확인 필요\)|\s*·?\s*확인 필요/g, '').trim();
    nv.pend = pendOf(nv.c, nv.m);
    await db.doc('tx/' + t.id).set(nv);
    dropMonth(t.ym); dropMonth(nv.ym);
    try {
      if (f.a !== undefined || f.n !== undefined) await learnVarFixed(nv.n, nv.a, nv.d);
      if (t.ff === true && (trim(nv.n) !== trim(t.n) || nv.c !== t.c)) await syncFixedName(t.n, nv.n, nv.c !== t.c ? nv.c : '');
    } finally { touch(); }
    return { ok: true, message: '고쳤어요' };
  }

  async function del(b) {
    await ready();
    const t = await checkTx(b.r, b.check);
    await db.doc('tx/' + t.id).delete();
    dropMonth(t.ym);
    touch();
    return { ok: true, message: (t.n || t.c || '') + ' ' + won(t.a) + ' 지웠어요' };
  }

  // 매달 토글: 켜면 그 내역으로 고정비를 만들고, 끄면 그 내역으로 만든 고정비만 지워요
  async function fixedToggle(b) {
    await ready();
    const t = await checkTx(b.r, b.check);
    const on = b.on === true || b.on === 'true';
    const name = trim(t.n), fx = st.fixed || [];
    await db.doc('tx/' + t.id).update({ ff: on });
    let msg = '', now = on;
    try {
      if (!on) {
        const f = fx.find(x => x.src === t.id) || fx.find(x => trim(x.n) === name && /^가계부/.test(String(x.memo || '')));
        if (f) { await db.doc('fixed/' + f.id).delete(); msg = '고정지출에서 뺐어요: ' + name; }
      } else {
        const amt = Number(t.a);
        const same = fx.find(x => trim(x.n) === name);
        if (!isYmd(t.d) || !name || !t.c || !(amt > 0)) {
          await db.doc('tx/' + t.id).update({ ff: false });
          now = false;
          msg = '날짜·카테고리·내용·금액이 다 있는 줄만 고정지출로 넣을 수 있어요';
        } else if (same) {
          if (b.v !== undefined) await db.doc('fixed/' + same.id).update({ v: !!b.v });
          msg = '이미 고정지출에 있어요: ' + name + ' (금액이 바뀌었으면 고정비 설정에서 고쳐 주세요)';
        } else {
          const day = +t.d.slice(8, 10);
          await db.collection('fixed').doc().set({ n: name, c: t.c, a: amt, p: t.p || '', d: day, s: t.ym, e: '', stop: false,
            v: !!b.v, memo: '가계부에서 등록 (' + shortToday() + ')', kw: t.p && t.p !== '현금' ? name : '', src: t.id, o: Date.now() });
          msg = '고정지출에 넣었어요: ' + name + ' ' + won(amt) + ' · 다음 달부터 매월 ' + day + '일에 자동으로 잡혀요';
        }
      }
    } finally { touch(); }
    return { ok: true, on: now, message: (msg || (on ? '고정지출에 넣었어요' : '고정 등록을 풀었어요')) + (now && b.v ? ' · 금액은 매달 확인할게요' : '') };
  }

  async function budgetSet(b) {
    await ready();
    const a = Math.round(Number(b.amount));
    if (!isFinite(a) || a < 0 || a > 1e10) throw fail('예산 금액을 확인해 주세요');
    await db.doc('config/app').update({ budget: a });
    touch();
    return { ok: true, amount: a, message: a ? '한 달 생활비 예산을 ' + won(a) + '으로 정했어요' : '예산을 비웠어요' };
  }
  async function setCard(card) {
    await ready();
    const k = Object.assign({}, cfg().card || {}, card);
    await db.doc('config/app').update({ card: k });
  }

  /* ── 고정비 ── */
  function fixedCheck(b) {
    const n = trim(b.n);
    if (!n) throw fail('이름을 넣어 주세요 (예: 넷플릭스, 관리비)');
    if (n.length > 40) throw fail('이름이 너무 길어요');
    const cat = (cfg().cats || []).find(c => c.name === b.c);
    if (!cat || (cat.kind !== '지출' && cat.kind !== '수입')) throw fail('카테고리를 골라 주세요');
    const a = Math.round(Number(b.a));
    if (!(a > 0)) throw fail('금액을 넣어 주세요');
    const d = Math.round(Number(b.d));
    if (!(d >= 1 && d <= 31)) throw fail('결제일은 1~31일 중에서 골라 주세요');
    const p = String(b.p || '');
    if (p && !(cfg().pays || []).some(x => x.name === p)) throw fail('없는 결제수단이에요: ' + p);
    return { n, c: cat.name, a, p, d, k: cat.kind };
  }
  function fixedDup(n, skipId) {
    const cur = curYm();
    return (st.fixed || []).some(x => x.id !== skipId && trim(x.n) === n && !(x.e && x.e < cur));
  }
  function fixedGet(i, check) {
    const f = (st.fixed || []).find(x => x.id === String(i));
    if (!f || (check && String(check.n || '') !== trim(f.n))) throw fail('고정비가 그새 바뀌었어요. 새로고침한 뒤 다시 해 주세요');
    return f;
  }
  function paidThisMonth(day) {
    const now = new Date(), last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    return now.getDate() >= Math.min(Number(day) || 1, last);
  }
  async function newFixed(f, ym, how, extra) {
    const ref = db.collection('fixed').doc();
    await ref.set(Object.assign({ n: f.n, c: f.c, a: f.a, p: f.p, d: f.d, s: ym, e: '', stop: f.stop === true, v: false,
      memo: how + ' (' + shortToday() + ')', kw: '', o: Date.now() }, extra || {}));
    return ref.id;
  }
  async function fixedAdd(b) {
    await ready();
    const f = fixedCheck(b);
    if (fixedDup(f.n, '')) throw fail('같은 이름이 이미 고정비에 있어요: ' + f.n);
    const id = await newFixed(f, curYm(), '앱에서 등록', b.v !== undefined ? { v: !!b.v } : null);
    touch();
    return { ok: true, i: id, message: f.n + ' 등록 · 매달 ' + f.d + '일에 자동으로 ' + (f.k === '수입' ? '들어와요' : '나가요') + (paidThisMonth(f.d) ? ' (이번 달 포함)' : '') };
  }
  async function fixedSave(b) {
    await ready();
    const r = fixedGet(b.i, b.check);
    const old = { n: trim(r.n), c: r.c || '', a: Number(r.a) || 0, p: r.p || '', d: Number(r.d) || 0 };
    const f = fixedCheck(Object.assign({}, old, b.f || {}));
    f.stop = r.stop === true;
    const oldVar = r.v === true, isVar = b.f && b.f.v !== undefined ? !!b.f.v : oldVar;
    if (f.n !== old.n && fixedDup(f.n, r.id)) throw fail('같은 이름이 이미 고정비에 있어요: ' + f.n);
    const cur = curYm();
    try {
      // 금액 고정 항목의 금액·결제일을 바꾸면 지난달까지는 옛 값, 이번 달부터 새 항목으로 이어 가요
      if (!isVar && (f.a !== old.a || f.d !== old.d) && r.s && r.s < cur && !r.e) {
        const nid = await newFixed(f, cur, '앱에서 금액·결제일 변경', { memo: r.memo || '', kw: r.kw || '' });
        await db.doc('fixed/' + r.id).update(Object.assign({ e: ymShift(cur, -1) }, isVar !== oldVar ? { v: isVar } : {}));
        return { ok: true, i: nid, message: '이번 달부터 바뀐 값으로 들어가요 (지난 기록은 그대로)' };
      }
      await db.doc('fixed/' + r.id).update({ n: f.n, c: f.c, a: f.a, p: f.p, d: f.d, v: isVar });
    } finally { touch(); }
    const msg = isVar !== oldVar ? (isVar ? '금액 변동으로 바꿨어요 · 매달 실제 금액을 확인해 달라고 할게요' : '금액 고정으로 바꿨어요') : '고쳤어요';
    return { ok: true, i: r.id, message: msg };
  }
  async function fixedEnd(b, hard) {
    await ready();
    const r = fixedGet(b.i, b.check);
    const item = { n: trim(r.n), c: r.c || '', a: Number(r.a) || 0, p: r.p || '', d: Number(r.d) || 0 };
    try {
      if (!hard && b.undo) { await db.doc('fixed/' + r.id).update({ e: '' }); return { ok: true, message: '해지를 취소했어요' }; }
      const cur = curYm();
      let endYm = '';
      if (!hard) {
        endYm = paidThisMonth(item.d) ? cur : ymShift(cur, -1);
        if (!r.s || endYm < r.s) hard = true;                               // 한 번도 안 나간 건 그냥 지워요
      }
      if (hard) { await db.doc('fixed/' + r.id).delete(); return { ok: true, deleted: true, item, message: '고정비에서 지웠어요: ' + item.n }; }
      await db.doc('fixed/' + r.id).update({ e: endYm });
      const verb = kind(item.c) === '수입' ? '들어와요' : '나가요';
      return { ok: true, end: endYm, message: '해지했어요 · ' + (endYm === cur ? '이번 달까지만 ' + verb : '이번 달부터 안 ' + verb) };
    } finally { touch(); }
  }

  /* ── 시트로 옮겨 적기 ── */
  let syncTimer = null, syncing = false, syncAgain = false, touchChain = Promise.resolve();
  const syncInfo = { state: 'idle', at: 0, err: '' };
  function touch() {
    const t = Date.now();
    touchChain = touchChain.then(() => db.doc('config/sync').update({ changedAt: t })
      .catch(() => db.doc('config/sync').set({ changedAt: t, syncedAt: 0 }))).catch(() => {});
    scheduleSync(4000);
  }
  function scheduleSync(ms) { clearTimeout(syncTimer); syncInfo.state = syncInfo.state === 'busy' ? 'busy' : 'wait'; syncTimer = setTimeout(runSync, ms); }
  async function runSync(force) {
    clearTimeout(syncTimer); syncTimer = null;
    if (syncing) { syncAgain = true; return; }
    syncing = true; syncInfo.state = 'busy'; onChange('sync');
    const started = Date.now();
    try {
      await touchChain;
      const all = (await db.collection('tx').get()).docs.map(dataOf);
      await SB.mirror({ tx: all, fixed: st.fixed || [], budget: cfg().budget, force: force === true });
      await db.doc('config/sync').update({ syncedAt: started }).catch(() => db.doc('config/sync').set({ changedAt: started, syncedAt: started }));
      syncInfo.state = 'ok'; syncInfo.at = Date.now(); syncInfo.err = '';
    } catch (e) {
      syncInfo.state = 'err'; syncInfo.err = (e && e.message) || String(e); syncInfo.code = e && e.code;
    } finally {
      syncing = false;
      onChange('sync');
      if (syncAgain) { syncAgain = false; scheduleSync(1500); }
    }
  }
  function syncIfNeeded() { const s = st.sync || {}; if ((Number(s.changedAt) || 0) > (Number(s.syncedAt) || 0)) scheduleSync(2500); }
  function flushSync() { if (syncTimer) runSync(); }

  /* ── 처음 한 번: 시트에서 가져오기 ── */
  async function pool(jobs, n, tick) {
    let i = 0;
    const worker = async () => { while (i < jobs.length) { const j = jobs[i++]; await j(); tick(); } };
    await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker));
  }
  async function importFromSheet(progress) {
    const X = await SB.readForImport();
    const T = SB._t;
    const jobs = [];
    X.led.forEach((r, i) => {
      if (r[0] === '' || r[0] === null) return;
      const d = T.ymdOf(r[0]);
      if (!d) return;
      const c = String(r[1] || ''), m = String(r[6] || '');
      const body = { d, ym: d.slice(0, 7), c, n: String(r[2] || ''), a: Number(r[3]) || 0, p: String(r[4] || ''), rc: r[5] === true, m, ff: r[7] === true, pend: pendOf(c, m), o: i + 2 };
      jobs.push(() => db.doc('tx/imp' + String(i + 2).padStart(5, '0')).set(body));
    });
    X.fx.forEach((r, i) => {
      const n = trim(r[0]);
      if (!n) return;
      const body = { n, c: String(r[1] || ''), a: typeof r[2] === 'number' ? r[2] : (Number(r[2]) || 0), p: String(r[3] || ''), d: Number(r[4]) || 0,
                     s: T.ymOf(r[5]), e: T.ymOf(r[6]), stop: r[7] === true, memo: String(r[9] || ''), kw: String(r[10] || ''), v: r[11] === true, o: i + 2 };
      jobs.push(() => db.doc('fixed/impf' + String(i + 2).padStart(3, '0')).set(body));
    });
    let done = 0;
    progress(0, jobs.length);
    await pool(jobs, 4, () => progress(++done, jobs.length));
    const N = X.named;
    await db.doc('config/sync').set({ changedAt: 0, syncedAt: Date.now() });
    await db.doc('config/app').set({
      cats: X.cats, pays: X.pays, budget: Number(N.LIVING_COST) || 0,
      card: { payday: N.CARD_PAYDAY === '' ? 1 : N.CARD_PAYDAY, min: N.CARD_MIN, period: N.CARD_PERIOD, cutday: N.CARD_CUTDAY, cutoff: N.CARD_CUTOFF },
      holidays: X.holidays, importedAt: Date.now(), version: 1
    });
    return { tx: jobs.length };
  }
  // 앱 저장소의 가계부를 비우고 시트에서 다시 가져와요 (설정 → 다시 가져오기)
  async function reimport(progress) {
    const [tx, fx] = await Promise.all([db.collection('tx').get(), db.collection('fixed').get()]);
    const jobs = tx.docs.map(d => () => db.doc('tx/' + d.id).delete()).concat(fx.docs.map(d => () => db.doc('fixed/' + d.id).delete()));
    let done = 0;
    await pool(jobs, 4, () => progress(++done, jobs.length, '비우는 중'));
    st.months.clear();
    await db.doc('config/app').delete();
    return importFromSheet(progress);
  }
  // 설정 탭에서 카드 결제일 등을 바꾸면 시트가 다시 계산한 값을 가져와요
  async function refreshCardFromSheet() {
    const N = await SB.readNamed(['CARD_PAYDAY', 'CARD_MIN', 'CARD_PERIOD', 'CARD_CUTDAY', 'CARD_CUTOFF', 'LIVING_COST']);
    const card = { payday: N.CARD_PAYDAY, min: N.CARD_MIN, period: N.CARD_PERIOD, cutday: N.CARD_CUTDAY, cutoff: N.CARD_CUTOFF };
    await db.doc('config/app').update({ card });
  }

  async function run(action, b = {}) {
    switch (action) {
      case 'app_boot': return boot(b);
      case 'app_ledger': await ready(); return { ok: true, ledger: await ledger(b.month) };
      case 'app_add': return add(b);
      case 'app_update': return update(b);
      case 'app_delete': return del(b);
      case 'app_fixed': return fixedToggle(b);
      case 'app_budget': return budgetSet(b);
      case 'app_fixed_add': return fixedAdd(b);
      case 'app_fixed_save': return fixedSave(b);
      case 'app_fixed_end': return fixedEnd(b, false);
      case 'app_fixed_delete': return fixedEnd(b, true);
      default: throw fail('알 수 없는 요청이에요: ' + action);
    }
  }
  const ACTIONS = new Set(['app_boot', 'app_ledger', 'app_add', 'app_update', 'app_delete', 'app_fixed', 'app_budget',
    'app_fixed_add', 'app_fixed_save', 'app_fixed_end', 'app_fixed_delete']);

  return { init, ready, needsImport, importFromSheet, reimport, refreshCardFromSheet, setCard, run, ACTIONS,
           syncIfNeeded, flushSync, runSync, syncInfo, state: st };
})();
if (typeof module !== 'undefined') module.exports = LDB;
