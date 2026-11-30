/* ── 시트 백엔드 ──
 * 예전에는 Apps Script 웹 앱(app_* 함수)이 하던 일을 이 페이지가 직접 해요.
 * 구글 시트는 Claude의 Google Sheets 커넥터로 읽고 쓰고, 계산(가계부 전체·대시보드 수식)은 지금처럼 시트가 맡아요.
 * 시트 구조·규칙은 gas/Code.gs의 app_* 함수와 똑같이 맞췄어요.
 */
const SB = (() => {
  const SID = '1opK41aXB8vl_7LGYoYTdYdV5QQHiGS3nxYsvmYzDAcQ';
  const T = { led: '가계부', all: '가계부 전체', fx: '고정지출', set: '설정', dash: '대시보드', snap: '스냅샷' };
  const APP_SHEETS = { hold: '보유종목', cash: '현금·기타', set: '설정' };
  const FIXED_ROWS = 50, FLAG_COL = 8, VAR_COL = 12, INPUT_BG = '#fff8e0';
  const SET_HIDE = ['웹 앱 URL', '비밀키', '문자 자동입력 (단축어에 넣을 값)', '가계부 월간: 보는 달', '가계부 월간: 달력 시작일',
    '현대카드 이용기간 마감일', '현대카드 마감 월'];
  const PG_NAMES = ['이니시스', 'KCP', '한국사이버결제', '토스페이먼츠', '나이스페이', 'NICEPAY', '나이스정보통신',
    '다날', '네이버페이', 'NAVERPAY', '카카오페이', 'KAKAOPAY', '페이코', 'PAYCO', '스마일페이', 'SSG페이', 'KSNET',
    '갤럭시아', '모빌리언스', '페이레터', '헥토', '세틀뱅크', 'KICC', '한국정보통신', '이지페이', '페이팔', 'PAYPAL'];

  let transport = null;            // async (tool, input) => payload
  let meta = null;                 // 탭 id·크기, 이름 붙은 칸 위치
  let raw = null, rawAt = 0;       // 마지막으로 읽은 가계부 묶음 (30초 동안 다시 써요)

  /* ── 작은 도구 ── */
  const EPOCH = Date.UTC(1899, 11, 30);
  const pad = n => (n < 10 ? '0' : '') + n;
  function serialOf(s) {
    const m = String(s || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!m) throw new Error('날짜 형식이 맞지 않아요: ' + s);
    return (Date.UTC(+m[1], +m[2] - 1, +m[3]) - EPOCH) / 864e5;
  }
  function ymdOf(v) {
    if (typeof v === 'number' && v > 0) {
      const d = new Date(EPOCH + Math.floor(v) * 864e5);
      return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
    }
    if (typeof v === 'string') { const m = v.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[1] + '-' + m[2] + '-' + m[3]; }
    return '';
  }
  function ymOf(v) {
    if (v === '' || v === null || v === undefined) return '';
    if (typeof v === 'string') { const m = v.match(/^(\d{4})[-.\/]\s*(\d{1,2})/); return m ? m[1] + '-' + pad(+m[2]) : ''; }
    const d = ymdOf(v);
    return d ? d.slice(0, 7) : '';
  }
  const ymSerial = ym => serialOf(ym + '-01');
  function nowYmd() { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  const curYm = () => nowYmd().slice(0, 7);
  function ymShift(ym, k) {
    const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + k, 1));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1);
  }
  const shortToday = () => { const d = new Date(); return (d.getMonth() + 1) + '/' + d.getDate(); };
  const won = n => { const v = Math.round(Number(n) || 0); return (v < 0 ? '-' : '') + String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '원'; };
  const norm = s => String(s || '').replace(/\s+/g, '').toUpperCase();
  const isPg = m => PG_NAMES.some(k => norm(m).indexOf(norm(k)) >= 0);
  const empty = v => v === '' || v === null || v === undefined;
  function colA(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
  const q = t => "'" + String(t).replace(/'/g, "''") + "'";
  const A1 = (t, r1, c1, r2, c2) => q(t) + '!' + colA(c1) + r1 + (r2 ? ':' + colA(c2) + r2 : '');
  function hex(c, def) {
    if (!c) return def;
    return '#' + ['red', 'green', 'blue'].map(k => Math.round((c[k] || 0) * 255).toString(16).padStart(2, '0')).join('');
  }
  function fail(msg) { return new Error(msg); }

  /* ── 커넥터 호출 ── */
  function setTransport(fn) { transport = fn; }
  async function call(tool, input) {
    if (!transport) throw Object.assign(new Error('시트 연결이 준비되지 않았어요'), { code: 'not_granted' });
    let p = await transport(tool, Object.assign({ spreadsheetId: SID }, input));
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { /* 그대로 */ } }
    if (p && p.content && typeof p.content === 'object' && !Array.isArray(p.content)) p = p.content;
    return p || {};
  }
  const wait = ms => new Promise(r => setTimeout(r, ms));
  // 읽기만 한 번 다시 해 봐요 (쓰기는 두 번 들어갈 수 있어서 다시 하지 않아요)
  async function read(tool, input) {
    try { return await call(tool, input); }
    catch (e) {
      if (!e || !e.retryable) throw e;
      await wait(Math.min(e.retryAfterMs || 0, 8000) || (700 + Math.random() * 800));
      return call(tool, input);
    }
  }

  async function ensureMeta(force) {
    if (meta && !force) return meta;
    const p = await read('get_spreadsheet', {
      fields: ['sheets.properties.sheetId', 'sheets.properties.title', 'sheets.properties.gridProperties.rowCount',
               'sheets.properties.gridProperties.columnCount', 'namedRanges']
    });
    const m = { sheets: {}, byId: {}, named: {} };
    (p.sheets || []).forEach(s => {
      const pr = s.properties || {}, g = pr.gridProperties || {};
      m.sheets[pr.title] = { id: pr.sheetId || 0, rows: g.rowCount || 1000, cols: g.columnCount || 26 };
      m.byId[pr.sheetId || 0] = pr.title;
    });
    (p.namedRanges || []).forEach(n => {
      const r = n.range || {};
      m.named[n.name] = { sheet: m.byId[r.sheetId || 0], r: (r.startRowIndex || 0) + 1, c: (r.startColumnIndex || 0) + 1,
                          r2: r.endRowIndex || (r.startRowIndex || 0) + 1, c2: r.endColumnIndex || (r.startColumnIndex || 0) + 1 };
    });
    if (!m.sheets[T.led]) throw fail('시트에서 \'가계부\' 탭을 찾지 못했어요');
    meta = m;
    return m;
  }
  function sheetId(t) { const s = meta && meta.sheets[t]; if (!s) throw fail('시트에서 \'' + t + '\' 탭을 찾지 못했어요'); return s.id; }
  function rowsOf(t) { return (meta && meta.sheets[t] && meta.sheets[t].rows) || 1000; }

  // 여러 범위를 한 번에 읽어요. 범위마다 [줄][칸] 모양의 셀 객체를 돌려줘요 (빈 칸은 {})
  const F_VAL = ['sheets.data.rowData.values.effectiveValue'];
  async function grid(ranges, fields = F_VAL) {
    const p = await read('get_spreadsheet', {
      ranges: ranges.map(r => A1(r.t, r.r1, r.c1, r.r2, r.c2)), includeGridData: true,
      fields: ['sheets.properties.title', 'sheets.data.startRow', 'sheets.data.startColumn'].concat(fields)
    });
    const out = ranges.map(() => []);
    (p.sheets || []).forEach(s => {
      const title = (s.properties || {}).title;
      (s.data || []).forEach(d => {
        const sr = d.startRow || 0, sc = d.startColumn || 0;
        let idx = ranges.findIndex(r => r.t === title && r.r1 - 1 === sr && r.c1 - 1 === sc);
        if (idx < 0) {
          const same = ranges.map((r, i) => r.t === title ? i : -1).filter(i => i >= 0);
          if (same.length === 1) idx = same[0];
        }
        if (idx < 0) return;
        const r = ranges[idx], w = r.c2 - r.c1 + 1, n = r.r2 - r.r1 + 1;
        (d.rowData || []).slice(0, n).forEach((rd, i) => {
          const row = [];
          for (let j = 0; j < w; j++) row.push(((rd && rd.values) || [])[j] || {});
          out[idx][i] = row;
        });
      });
    });
    // 끝의 빈 줄은 안 오니까, 중간에 빠진 줄만 채워요
    out.forEach((g, k) => {
      const w = ranges[k].c2 - ranges[k].c1 + 1;
      for (let i = 0; i < g.length; i++) if (!g[i]) g[i] = Array.from({ length: w }, () => ({}));
    });
    return out;
  }
  function ev(cell) {
    const e = cell && cell.effectiveValue;
    if (!e) return '';
    if (e.numberValue !== undefined) return e.numberValue;
    if (e.stringValue !== undefined) return e.stringValue;
    if (e.boolValue !== undefined) return e.boolValue;
    return '';
  }
  const vals = g => g.map(r => r.map(ev));
  const disp = c => (c && c.formattedValue !== undefined) ? String(c.formattedValue) : '';
  const isFormula = c => !!(c && c.userEnteredValue && c.userEnteredValue.formulaValue);

  async function put(t, r, c, rows) {
    const w = Math.max.apply(null, rows.map(x => x.length));
    await call('update_values', { range: A1(t, r, c, r + rows.length - 1, c + w - 1), values: rows.map(x => x.map(v => (v === null || v === undefined) ? '' : v)) });
  }
  async function batch(requests) { await call('update_spreadsheet', { requests }); }
  function ymFormatReq(t, r) {
    return { repeatCell: { range: { sheetId: sheetId(t), startRowIndex: r - 1, endRowIndex: r, startColumnIndex: 5, endColumnIndex: 7 },
      cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm' } } }, fields: 'userEnteredFormat.numberFormat' } };
  }

  /* ── 읽기: 가계부 묶음 ── */
  async function readCore(force) {
    if (raw && !force && Date.now() - rawAt < 30000) return raw;
    await ensureMeta();
    const nm = meta.named;
    const names = ['LIVING_COST', 'CARD_PAYDAY', 'CARD_MIN', 'CARD_PERIOD'].filter(k => nm[k] && nm[k].sheet);
    const ledN = rowsOf(T.led), allN = rowsOf(T.all);
    const ranges = [
      { t: T.led, r1: 2, c1: 1, r2: ledN, c2: 5 },          // 날짜~결제수단 (F 현금영수증은 빈 줄까지 FALSE라 따로 안 읽어요)
      { t: T.led, r1: 2, c1: 7, r2: ledN, c2: 8 },          // 메모, 고정 등록
      { t: T.all, r1: 2, c1: 1, r2: allN, c2: 13 },
      { t: T.fx, r1: 2, c1: 1, r2: FIXED_ROWS + 1, c2: 12 },
      { t: T.set, r1: 2, c1: 12, r2: 40, c2: 15 },
      { t: T.set, r1: 2, c1: 17, r2: 4, c2: 18 }
    ].concat(names.map(k => ({ t: nm[k].sheet, r1: nm[k].r, c1: nm[k].c, r2: nm[k].r, c2: nm[k].c })));
    const g = (await grid(ranges)).map(vals);
    const [ledA, ledG, all, fx, cats, pays] = g;
    const named = {};
    names.forEach((k, i) => { named[k] = ((g[6 + i] || [])[0] || [])[0]; });
    const n = Math.max(ledA.length, ledG.length);
    const led = [];
    for (let i = 0; i < n; i++) {
      const a = ledA[i] || ['', '', '', '', ''], b = ledG[i] || ['', ''];
      led.push([a[0], a[1], a[2], a[3], a[4], '', b[0], b[1]]);
    }
    raw = {
      led, all, fx,
      cats: cats.filter(r => r[0]).map(r => ({ name: String(r[0]), kind: String(r[1]), fixed: String(r[2]), desc: String(r[3] || '') })),
      pays: pays.filter(r => r[0]).map(r => ({ name: String(r[0]), type: String(r[1]) })),
      named
    };
    rawAt = Date.now();
    return raw;
  }
  async function catsPays() { return raw || readCore(); }
  async function fxRows() {
    const [g] = await grid([{ t: T.fx, r1: 2, c1: 1, r2: FIXED_ROWS + 1, c2: 12 }]);
    const v = vals(g);
    while (v.length < FIXED_ROWS) v.push(['', '', '', '', '', '', '', '', '', '', '', '']);
    return v;
  }

  function ledgerOf(R, month) {
    const ym = /^\d{4}-\d{2}$/.test(String(month || '')) ? String(month) : curYm();
    const prev = ymShift(ym, -1);
    const ledRows = [];
    R.led.forEach((r, i) => { if (!empty(r[0])) ledRows.push({ row: i + 2, fixedFlag: r[7] === true }); });
    const rows = [], prevCat = {};
    R.all.forEach((r, i) => {
      if (empty(r[0])) return;
      const d = ymdOf(r[0]);
      if (!d) return;
      const mk = d.slice(0, 7);
      const isFx = String(r[6]) === '고정지출 자동';
      const src = (!isFx && i < ledRows.length) ? ledRows[i] : null;
      if (mk === prev && String(r[7]) === '지출') prevCat[r[1]] = (prevCat[r[1]] || 0) + (Number(r[3]) || 0);
      if (mk !== ym) return;
      rows.push({
        r: src ? src.row : 0, d, c: String(r[1] || ''), n: String(r[2] || ''), a: Number(r[3]) || 0,
        p: String(r[4] || ''), rc: r[5] === true, m: String(r[6] || ''), g: String(r[7] || ''), fv: String(r[8] || ''),
        pt: String(r[9] || ''), due: r[10] ? ymdOf(r[10]) : '', fx: isFx, ff: src ? src.fixedFlag : false
      });
    });
    rows.sort((p, q) => (p.d < q.d ? 1 : p.d > q.d ? -1 : (q.r - p.r)));
    return { month: ym, rows, prevCat };
  }

  function fixedList(fx, cats) {
    const kind = {};
    cats.forEach(c => { kind[c.name] = c.kind; });
    const cur = curYm(), out = [];
    fx.forEach((r, i) => {
      const n = String(r[0] || '').trim();
      if (!n) return;
      const e = ymOf(r[6]);
      if (e && e < cur) return;                                         // 지난달까지 끝난 줄은 숨겨요
      out.push({ i: i + 2, n, c: String(r[1] || ''), a: Number(r[2]) || 0, p: String(r[3] || ''), d: Number(r[4]) || 0,
                 s: ymOf(r[5]), e, stop: r[7] === true, k: kind[r[1]] || '', st: String(r[8] || ''), v: r[11] === true });
    });
    out.sort((p, q) => (p.k === q.k ? p.d - q.d : p.k === '지출' ? -1 : q.k === '지출' ? 1 : 0));
    return out;
  }

  function budgetOf(ym, rows, amount) {
    let living = 0, fixedSpent = 0;
    rows.forEach(r => {
      if (r.g !== '지출') return;
      if (r.fx || r.fv === '고정') fixedSpent += r.a; else living += r.a;
    });
    return { month: ym, amount: Number(amount) || 0, living, fixedSpent };
  }

  async function boot(b) {
    const R = await readCore(true);
    const pending = [];
    R.led.forEach((r, i) => {
      if (empty(r[0])) return;
      if (!(r[1] === '' || String(r[6] || '').indexOf('확인 필요') >= 0)) return;
      const guess = (String(r[6] || '').match(/\(([^()?]+)\?\)/) || [])[1] || '';
      pending.push({ r: i + 2, d: ymdOf(r[0]), n: String(r[2] || ''), a: Number(r[3]) || 0, p: String(r[4] || ''),
                     m: String(r[6] || ''), guess, pg: isPg(r[2]) });
    });
    const ledger = ledgerOf(R, b.month);
    const cur = curYm();
    const curRows = ledger.month === cur ? ledger.rows : ledgerOf(R, cur).rows;
    const fixed = fixedList(R.fx, R.cats);
    return {
      ok: true, today: nowYmd(), cats: R.cats, pays: R.pays,
      card: { payday: R.named.CARD_PAYDAY, min: R.named.CARD_MIN, period: R.named.CARD_PERIOD },
      pending, ledger, fixed, budget: budgetOf(cur, curRows, R.named.LIVING_COST)
    };
  }

  /* ── 가계부 쓰기 ── */
  async function checkRow(row, check) {
    row = Number(row);
    if (!(row >= 2)) throw fail('줄 번호가 없어요');
    const [g] = await grid([{ t: T.led, r1: row, c1: 1, r2: row, c2: 8 }]);
    const v = (g[0] || []).map(ev);
    while (v.length < 8) v.push('');
    if (empty(v[0])) throw fail('그 줄이 비어 있어요. 새로고침해 주세요');
    if (check) {
      const d = ymdOf(v[0]);
      if ((check.d && check.d !== d) || (check.a !== undefined && Number(check.a) !== Number(v[3]))) {
        throw fail('시트 내용이 바뀌었어요. 새로고침한 뒤 다시 해 주세요');
      }
    }
    return v;
  }

  async function appendLedger(row) {
    await ensureMeta();
    const n = rowsOf(T.led);
    const [g] = await grid([{ t: T.led, r1: 2, c1: 1, r2: n, c2: 1 }]);
    let last = 0;
    for (let i = g.length - 1; i >= 0; i--) { if (!empty(ev(g[i][0]))) { last = i + 1; break; } }
    const target = last + 2;
    if (target > n) {
      await batch([{ appendDimension: { sheetId: sheetId(T.led), dimension: 'ROWS', length: 200 } }]);
      meta.sheets[T.led].rows += 200;
    }
    await put(T.led, target, 1, [row]);
    return target;
  }

  // 금액 변동 고정비: 실제 금액이 들어오면 그 금액을 다음 달 예상 금액으로 써요
  async function learnVarFixed(name, amount, serial) {
    name = String(name || '').trim();
    const a = Math.abs(Number(amount) || 0);
    if (!name || !a) return '';
    const d = ymdOf(serial);
    if (!d) return '';
    const cur = curYm();
    if (d.slice(0, 7) < ymShift(cur, -1)) return '';                     // 지난달·이번 달 실제 금액만 배워요
    if (raw && !raw.fx.some(x => String(x[0]).trim() === name && x[VAR_COL - 1] === true)) return '';
    const rows = await fxRows();
    const i = rows.findIndex(x => String(x[0]).trim() === name && x[VAR_COL - 1] === true && !(ymOf(x[6]) && ymOf(x[6]) < cur));
    if (i < 0 || Number(rows[i][2]) === a) return '';
    await put(T.fx, i + 2, 3, [[a]]);
    return name;
  }

  async function add(b) {
    const amt = Number(b.a);
    if (!isFinite(amt) || amt === 0) throw fail('금액을 넣어 주세요');
    const { cats, pays } = await catsPays();
    if (b.c && !cats.some(c => c.name === b.c)) throw fail('없는 카테고리예요: ' + b.c);
    if (b.p && !pays.some(p => p.name === b.p)) throw fail('없는 결제수단이에요: ' + b.p);
    const row = [serialOf(b.d), b.c || '', String(b.n || '').trim(), amt, b.p || '', b.rc ? true : false, String(b.m || '').trim() || '앱 입력'];
    const at = await appendLedger(row);
    let learned = '';
    try { learned = await learnVarFixed(row[2], amt, row[0]); } catch (e) { /* 저장은 됐으니 그대로 */ }
    raw = null;
    return { ok: true, row: at, message: (b.c || '미분류') + ' ' + won(amt) + ' 저장했어요' + (learned ? ' · 다음 달 예상 금액도 바꿨어요' : '') };
  }

  // 고정 등록된 줄의 이름·카테고리를 바꾸면 고정지출 표도 따라가요 (안 그러면 자동 줄이 한 번 더 생겨요)
  async function syncFixedName(oldName, newName, newCat) {
    oldName = String(oldName || '').trim(); newName = String(newName || '').trim();
    if (!oldName || !newName) return '';
    const rows = await fxRows(), cur = curYm();
    const alive = x => !(ymOf(x[6]) && ymOf(x[6]) < cur);
    const i = rows.findIndex(x => String(x[0]).trim() === oldName && alive(x));
    if (i < 0) return '';
    if (newName !== oldName && rows.some((x, j) => j !== i && String(x[0]).trim() === newName && alive(x))) return '';
    const t = i + 2;
    if (newName !== oldName) {
      await put(T.fx, t, 1, [[newName, newCat || rows[i][1]]]);
      if (String(rows[i][10]).trim() === oldName) await put(T.fx, t, 11, [[newName]]);
    } else if (newCat) await put(T.fx, t, 2, [[newCat]]);
    return newName;
  }

  async function update(b) {
    const v = await checkRow(b.r, b.check);
    const f = b.f || {};
    const { cats, pays } = await catsPays();
    if (f.c !== undefined && f.c !== '' && !cats.some(c => c.name === f.c)) throw fail('없는 카테고리예요: ' + f.c);
    if (f.p !== undefined && f.p !== '' && !pays.some(p => p.name === f.p)) throw fail('없는 결제수단이에요: ' + f.p);
    const memo = String(v[6] || '');
    const nv = [
      f.d !== undefined ? serialOf(f.d) : v[0],
      f.c !== undefined ? f.c : v[1],
      f.n !== undefined ? String(f.n) : v[2],
      f.a !== undefined ? Number(f.a) : v[3],
      f.p !== undefined ? f.p : v[4],
      f.rc !== undefined ? !!f.rc : v[5] === true,
      f.m !== undefined ? String(f.m) : v[6]
    ];
    if (!isFinite(Number(nv[3])) || Number(nv[3]) === 0) throw fail('금액이 맞지 않아요');
    // 카테고리를 고르면(같은 걸 다시 골라도) '확인 필요' 표시를 지워서 확인할 결제 목록에서 빠지게 해요
    if (f.c && f.m === undefined && memo.indexOf('확인 필요') >= 0) nv[6] = memo.replace(/\s*\(확인 필요\)|\s*·?\s*확인 필요/g, '').trim();
    await put(T.led, Number(b.r), 1, [nv]);
    try {
      if (f.a !== undefined || f.n !== undefined) await learnVarFixed(nv[2], nv[3], nv[0]);
      if (v[FLAG_COL - 1] === true && (String(nv[2]).trim() !== String(v[2]).trim() || nv[1] !== v[1])) {
        await syncFixedName(v[2], nv[2], nv[1] !== v[1] ? nv[1] : '');
      }
    } finally { raw = null; }
    return { ok: true, message: '고쳤어요' };
  }

  async function del(b) {
    const v = await checkRow(b.r, b.check);
    await ensureMeta();
    await batch([{ deleteDimension: { range: { sheetId: sheetId(T.led), dimension: 'ROWS', startIndex: Number(b.r) - 1, endIndex: Number(b.r) } } }]);
    meta.sheets[T.led].rows = Math.max(1, meta.sheets[T.led].rows - 1);
    raw = null;
    return { ok: true, message: (v[2] || '') + ' ' + won(v[3]) + ' 지웠어요' };
  }

  // 체크: 그 줄의 이름·카테고리·금액·결제수단·날짜(일)로 고정지출에 한 줄 추가 (시작월은 그 줄의 달)
  // 체크 해제: 이 체크로 들어간 고정지출 줄만 지워요
  async function toggleFixed(row, v) {
    const on = v[FLAG_COL - 1] === true;
    const name = String(v[2] || '').trim();
    const rows = await fxRows();
    const same = rows.findIndex(x => String(x[0]).trim() === name && name !== '');
    if (!on) {
      if (same >= 0 && /^가계부 \d+행에서 등록/.test(String(rows[same][9]))) {
        const t = same + 2;
        await put(T.fx, t, 1, [['', '', '', '', '', '', '', false]]);
        await put(T.fx, t, 10, [['', '']]);
        return { msg: '고정지출에서 뺐어요: ' + name };
      }
      return { msg: '' };
    }
    const d = ymdOf(v[0]), amt = Number(v[3]);
    if (!d || !name || !v[1] || !(amt > 0)) return { msg: '날짜·카테고리·내용·금액이 다 있는 줄만 고정지출로 넣을 수 있어요', revert: true };
    if (same >= 0) return { msg: '이미 고정지출에 있어요: ' + name + ' (금액이 바뀌었으면 고정비 설정에서 고쳐 주세요)', row: same + 2 };
    const emptyAt = rows.findIndex(x => empty(x[0]));
    if (emptyAt < 0) return { msg: '고정지출 표가 꽉 찼어요 (' + FIXED_ROWS + '개)', revert: true };
    const pay = String(v[4] || '');
    const kw = pay && pay !== '현금' ? name : '';
    const t = emptyAt + 2, day = Number(d.slice(8, 10));
    await put(T.fx, t, 1, [[name, v[1], amt, pay, day, ymSerial(d.slice(0, 7)), '', false]]);
    await put(T.fx, t, 10, [['가계부 ' + row + '행에서 등록 (' + shortToday() + ')', kw]]);
    try { await batch([ymFormatReq(T.fx, t)]); } catch (e) { /* 서식은 없어도 돼요 */ }
    return { msg: '고정지출에 넣었어요: ' + name + ' ' + won(amt) + ' · 다음 달부터 매월 ' + day + '일에 자동으로 잡혀요', row: t };
  }

  async function fixedToggle(b) {
    const v = await checkRow(b.r, b.check);
    const on = b.on === true || b.on === 'true';
    await ensureMeta();
    await put(T.led, Number(b.r), FLAG_COL, [[on]]);
    v[FLAG_COL - 1] = on;
    let res, now = on;
    try {
      res = await toggleFixed(Number(b.r), v);
      if (res.revert) { await put(T.led, Number(b.r), FLAG_COL, [[false]]); now = false; }
      if (now && b.v !== undefined && res.row) await put(T.fx, res.row, VAR_COL, [[!!b.v]]);
    } finally { raw = null; }
    return { ok: true, on: now, message: (res.msg || (on ? '고정지출에 넣었어요' : '고정 등록을 풀었어요')) + (now && b.v ? ' · 금액은 매달 확인할게요' : '') };
  }

  /* ── 한 달 예산 ── */
  async function budgetSet(b) {
    const a = Math.round(Number(b.amount));
    if (!isFinite(a) || a < 0 || a > 1e10) throw fail('예산 금액을 확인해 주세요');
    await ensureMeta();
    const n = meta.named.LIVING_COST;
    if (!n || !n.sheet) throw fail('설정 탭에서 예산 칸(LIVING_COST)을 찾지 못했어요');
    await put(n.sheet, n.r, n.c, [[a]]);
    raw = null;
    return { ok: true, amount: a, message: a ? '한 달 생활비 예산을 ' + won(a) + '으로 정했어요' : '예산을 비웠어요' };
  }

  /* ── 고정비 (고정지출 표) ── */
  async function fixedCheck(b) {
    const n = String(b.n || '').trim();
    if (!n) throw fail('이름을 넣어 주세요 (예: 넷플릭스, 관리비)');
    if (n.length > 40) throw fail('이름이 너무 길어요');
    const { cats, pays } = await catsPays();
    const cat = cats.find(c => c.name === b.c);
    if (!cat || (cat.kind !== '지출' && cat.kind !== '수입')) throw fail('카테고리를 골라 주세요');
    const a = Math.round(Number(b.a));
    if (!(a > 0)) throw fail('금액을 넣어 주세요');
    const d = Math.round(Number(b.d));
    if (!(d >= 1 && d <= 31)) throw fail('결제일은 1~31일 중에서 골라 주세요');
    const p = String(b.p || '');
    if (p && !pays.some(x => x.name === p)) throw fail('없는 결제수단이에요: ' + p);
    return { n, c: cat.name, a, p, d, k: cat.kind };
  }
  function fixedDup(rows, n, skipRow) {
    const cur = curYm();
    return rows.findIndex((r, i) => i + 2 !== skipRow && String(r[0] || '').trim() === n && !(ymOf(r[6]) && ymOf(r[6]) < cur));
  }
  async function fixedWrite(rows, f, ym, how) {
    const at = rows.findIndex(r => empty(r[0]));
    if (at < 0) throw fail('고정지출 표가 꽉 찼어요 (' + FIXED_ROWS + '줄). 시트에서 끝난 줄을 정리해 주세요');
    const t = at + 2;
    await put(T.fx, t, 1, [[f.n, f.c, f.a, f.p, f.d, ymSerial(ym), '', f.stop === true]]);
    await put(T.fx, t, 10, [[how + ' (' + shortToday() + ')', '']]);
    try { await batch([ymFormatReq(T.fx, t)]); } catch (e) { /* 서식은 없어도 돼요 */ }
    rows[at] = [f.n, f.c, f.a, f.p, f.d, ymSerial(ym), '', false, '', '', '', false];
    return t;
  }
  async function fixedRowCheck(i, check) {
    const t = Number(i);
    if (!(t >= 2 && t <= FIXED_ROWS + 1)) throw fail('고정비 줄 번호가 맞지 않아요');
    const rows = await fxRows();
    const r = rows[t - 2];
    if (!String(r[0] || '').trim() || (check && String(check.n || '') !== String(r[0]).trim())) {
      throw fail('고정비 표가 그새 바뀌었어요. 새로고침한 뒤 다시 해 주세요');
    }
    return { r, rows };
  }
  // 이번 달 결제일이 지났는지 (월말보다 큰 결제일은 말일로)
  function paidThisMonth(day) {
    const now = new Date();
    const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    return now.getDate() >= Math.min(Number(day) || 1, last);
  }

  async function fixedAdd(b) {
    const f = await fixedCheck(b);
    const rows = await fxRows();
    if (fixedDup(rows, f.n, 0) >= 0) throw fail('같은 이름이 이미 고정비에 있어요: ' + f.n);
    const t = await fixedWrite(rows, f, curYm(), '앱에서 등록');
    raw = null;
    const paid = paidThisMonth(f.d);
    return { ok: true, i: t, message: f.n + ' 등록 · 매달 ' + f.d + '일에 자동으로 ' + (f.k === '수입' ? '들어와요' : '나가요') + (paid ? ' (이번 달 포함)' : '') };
  }

  async function fixedSave(b) {
    const t = Number(b.i);
    const { r, rows } = await fixedRowCheck(t, b.check);
    const old = { n: String(r[0]).trim(), c: String(r[1] || ''), a: Number(r[2]) || 0, p: String(r[3] || ''), d: Number(r[4]) || 0 };
    const f = await fixedCheck(Object.assign({}, old, b.f || {}));
    f.stop = r[7] === true;
    const oldVar = r[VAR_COL - 1] === true;
    const isVar = b.f && b.f.v !== undefined ? !!b.f.v : oldVar;
    if (f.n !== old.n && fixedDup(rows, f.n, t) >= 0) throw fail('같은 이름이 이미 고정비에 있어요: ' + f.n);
    if (isVar !== oldVar) await put(T.fx, t, VAR_COL, [[isVar]]);
    const cur = curYm(), start = ymOf(r[5]), end = ymOf(r[6]);
    try {
      // 금액 변동 항목은 금액이 예상치라 그 자리에서 바꿔요 (실제로 낸 달은 가계부 값이 쓰여서 지난 기록은 안 바뀌어요)
      if (!isVar && (f.a !== old.a || f.d !== old.d) && start && start < cur && !end) {
        // 지난달까지는 옛 금액·결제일 그대로 남기고, 이번 달부터 새 줄로 이어 가요
        const nt = await fixedWrite(rows, f, cur, '앱에서 금액·결제일 변경');
        await put(T.fx, t, 7, [[ymSerial(ymShift(cur, -1))]]);
        try { await batch([ymFormatReq(T.fx, t)]); } catch (e) { /* 서식은 없어도 돼요 */ }
        return { ok: true, i: nt, message: '이번 달부터 바뀐 값으로 들어가요 (지난 기록은 그대로)' };
      }
      await put(T.fx, t, 1, [[f.n, f.c, f.a, f.p, f.d]]);
    } finally { raw = null; }
    const msg = isVar !== oldVar ? (isVar ? '금액 변동으로 바꿨어요 · 매달 실제 금액을 확인해 달라고 할게요' : '금액 고정으로 바꿨어요') : '고쳤어요';
    return { ok: true, i: t, message: msg };
  }

  // hard=false: 해지 (종료월만 적어서 지난 기록은 남김) / hard=true: 기록까지 지우기 / b.undo: 해지 취소
  async function fixedEnd(b, hard) {
    const t = Number(b.i);
    const { r } = await fixedRowCheck(t, b.check);
    const item = { n: String(r[0]).trim(), c: String(r[1] || ''), a: Number(r[2]) || 0, p: String(r[3] || ''), d: Number(r[4]) || 0 };
    raw = null;
    if (!hard && b.undo) {
      await put(T.fx, t, 7, [['']]);
      return { ok: true, message: '해지를 취소했어요' };
    }
    const cur = curYm(), start = ymOf(r[5]);
    let endYm = '';
    if (!hard) {
      endYm = paidThisMonth(item.d) ? cur : ymShift(cur, -1);
      if (!start || endYm < start) hard = true;                             // 한 번도 안 나간 줄은 그냥 지워요
    }
    if (hard) {
      await put(T.fx, t, 1, [['', '', '', '', '', '', '', false]]);
      await put(T.fx, t, 10, [['', '', false]]);
      return { ok: true, deleted: true, item, message: '고정비에서 지웠어요: ' + item.n };
    }
    await put(T.fx, t, 7, [[ymSerial(endYm)]]);
    try { await batch([ymFormatReq(T.fx, t)]); } catch (e) { /* 서식은 없어도 돼요 */ }
    const { cats } = await catsPays();
    const inc = (cats.find(c => c.name === item.c) || {}).kind === '수입';
    const verb = inc ? '들어와요' : '나가요';
    return { ok: true, end: endYm, message: '해지했어요 · ' + (endYm === cur ? '이번 달까지만 ' + verb : '이번 달부터 안 ' + verb) };
  }

  /* ── 대시보드: 시트 모양 그대로 ── */
  function kindOf(bg, bold, fs, fc) {
    if (Number(fs) >= 16) return 'title';
    if (bg === '#eaeff7') return 'sec';
    if (bg === '#e9edf5') return 'th';
    if (bg === '#f4f6f8') return bold ? 'rh' : 'lab';
    if (bg === '#f7f8fb') return 'para';
    if (Number(fs) <= 9) return 'sub';
    if (bold) return 'val';
    if (fc === '#6b7180') return 'note';
    return 'txt';
  }
  // 기본 글자색이 아니면 의미 있는 색으로 (초록=좋음, 빨강=나쁨, 주황=주의)
  function tintOf(h) {
    if (!/^#[0-9a-f]{6}$/.test(h)) return '';
    const r = parseInt(h.slice(1, 3), 16), g = parseInt(h.slice(3, 5), 16), b = parseInt(h.slice(5, 7), 16);
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    if (max - min < 40) return '';
    if (g > r && g > b) return 'green';
    if (r > g && r > b) return (g > 90 ? 'orange' : 'red');
    return '';
  }
  async function dash() {
    await ensureMeta();
    const [[g], [sn]] = await Promise.all([
      grid([{ t: T.dash, r1: 1, c1: 2, r2: 120, c2: 8 }], ['sheets.data.rowData.values.formattedValue',
        'sheets.data.rowData.values.effectiveFormat.backgroundColor', 'sheets.data.rowData.values.effectiveFormat.textFormat.bold',
        'sheets.data.rowData.values.effectiveFormat.textFormat.fontSize', 'sheets.data.rowData.values.effectiveFormat.textFormat.foregroundColor']),
      meta.sheets[T.snap] ? grid([{ t: T.snap, r1: 2, c1: 1, r2: 400, c2: 3 }]) : Promise.resolve([[]])
    ]);
    const rows = g.map(r => r.map(c => {
      const v = disp(c);
      if (v === '') return null;
      const f = c.effectiveFormat || {}, tf = f.textFormat || {};
      const fc = hex(tf.foregroundColor, '#000000');
      const cell = { v, k: kindOf(hex(f.backgroundColor, '#ffffff'), !!tf.bold, tf.fontSize, fc) };
      const tint = tintOf(fc);
      if (tint) cell.t = tint;
      return cell;
    }));
    while (rows.length && rows[rows.length - 1].every(c => !c)) rows.pop();
    const snap = vals(sn).filter(r => typeof r[0] === 'number' && typeof r[1] === 'number')
      .map(r => ({ d: ymdOf(r[0]), fin: r[1], path: typeof r[2] === 'number' ? r[2] : null }));
    return { ok: true, rows, snap };
  }

  /* ── 보유종목·현금·기타·설정: 표 그대로 ── */
  async function optsFrom(cells) {   // 드롭다운 → {열: [선택지] | 'bool'}
    const out = {}, need = [];
    cells.forEach((c, j) => {
      const dv = c && c.dataValidation, cond = dv && dv.condition;
      if (!cond) return;
      const list = (cond.values || []).map(x => x.userEnteredValue);
      if (cond.type === 'ONE_OF_LIST') out[j] = { opts: list.map(String), optsD: list.map(String) };
      else if (cond.type === 'BOOLEAN') out[j] = 'bool';
      else if (cond.type === 'ONE_OF_RANGE' && list[0]) {
        const m = String(list[0]).replace(/^=/, '').match(/^'?(.+?)'?!\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)$/);
        if (m) need.push({ j, t: m[1].replace(/''/g, "'"), c1: colNum(m[2]), r1: +m[3], c2: colNum(m[4]), r2: +m[5] });
      }
    });
    if (need.length) {
      const gs = await grid(need.map(x => ({ t: x.t, r1: x.r1, c1: x.c1, r2: x.r2, c2: x.c2 })),
        ['sheets.data.rowData.values.effectiveValue', 'sheets.data.rowData.values.formattedValue']);
      need.forEach((x, k) => {
        const flat = [].concat.apply([], gs[k] || []);
        const o = [], d = [];
        flat.forEach(c => { const v = ev(c); if (!empty(v)) { o.push(v); d.push(disp(c) || String(v)); } });
        out[x.j] = { opts: o, optsD: d };
      });
    }
    return out;
  }
  function colNum(s) { let n = 0; for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }

  async function sheetTable(key) {
    const name = APP_SHEETS[key];
    if (!name) throw fail('없는 탭이에요');
    if (key === 'set') return setSheet();
    await ensureMeta();
    const cols0 = Math.min(rowsOf(name) ? meta.sheets[name].cols : 26, 26);
    const [hd] = await grid([{ t: name, r1: 1, c1: 1, r2: 1, c2: cols0 }], ['sheets.data.rowData.values.formattedValue']);
    const head = (hd[0] || []).map(disp);
    let cols = head.length;
    while (cols > 0 && !head[cols - 1]) cols--;
    if (!cols) return { ok: true, sheet: key, head: [], formula: [], opts: {}, rows: [] };
    const [g] = await grid([{ t: name, r1: 2, c1: 1, r2: 200, c2: cols }], ['sheets.data.rowData.values.formattedValue',
      'sheets.data.rowData.values.effectiveValue', 'sheets.data.rowData.values.userEnteredValue.formulaValue', 'sheets.data.rowData.values.dataValidation']);
    // 수식이 아래까지 깔려 있어서, 앞쪽 입력 칸(A~D)이 찬 마지막 줄까지만 봐요
    let n = 0;
    for (let i = g.length - 1; i >= 0; i--) {
      if (g[i].slice(0, Math.min(4, cols)).some(c => { const v = ev(c); return !empty(v) && v !== false; })) { n = i + 1; break; }
    }
    const rows = [];
    for (let i = 0; i < n; i++) {
      const r = g[i];
      const has = r.some(c => { const v = ev(c); return !isFormula(c) && !empty(v) && v !== false; });
      if (!has) continue;
      rows.push({ r: i + 2, v: r.map(ev), d: r.map(disp) });
    }
    const first = g[0] || [];
    const formula = Array.from({ length: cols }, (_, j) => isFormula(first[j]));
    const o = await optsFrom(Array.from({ length: cols }, (_, j) => first[j]));
    const opts = {};
    Object.keys(o).forEach(j => { opts[j] = o[j] === 'bool' ? 'bool' : o[j].optsD; });
    return { ok: true, sheet: key, head: head.slice(0, cols), formula, opts, rows };
  }

  async function setSheet() {
    const [g] = await grid([{ t: T.set, r1: 1, c1: 1, r2: 120, c2: 3 }], ['sheets.data.rowData.values.formattedValue',
      'sheets.data.rowData.values.effectiveValue', 'sheets.data.rowData.values.effectiveFormat.backgroundColor',
      'sheets.data.rowData.values.effectiveFormat.numberFormat', 'sheets.data.rowData.values.dataValidation']);
    const optCells = g.map(r => r[1]);
    const o = await optsFrom(optCells);
    const items = [];
    for (let i = 1; i < g.length; i++) {                 // 1행은 머리글
      const r = g[i];
      const label = disp(r[0]).trim();
      if (!label || SET_HIDE.indexOf(label) >= 0) continue;
      if (!disp(r[1]) && !disp(r[2])) { items.push({ sec: label }); continue; }
      const f = (r[1] && r[1].effectiveFormat) || {};
      const edit = hex(f.backgroundColor, '#ffffff') === INPUT_BG;
      const nfo = f.numberFormat || {};
      const nf = String(nfo.pattern || '');
      const raw0 = ev(r[1]);
      let type = 'text';
      if (/%/.test(nf) || nfo.type === 'PERCENT') type = 'pct';
      else if ((/y/.test(nf) && /d/.test(nf)) || nfo.type === 'DATE') type = 'date';
      else if (typeof raw0 === 'number' || /[#0]/.test(nf)) type = 'num';
      const op = o[i] && o[i] !== 'bool' ? o[i] : null;
      items.push({ r: i + 1, label, v: type === 'date' && typeof raw0 === 'number' ? ymdOf(raw0) : raw0, d: disp(r[1]), desc: disp(r[2]),
                   edit, type: op ? 'opt' : type, opts: op ? op.opts : null, optsD: op ? op.optsD : null });
    }
    return { ok: true, sheet: 'set', items };
  }

  // 칸 고치기: {sheet, cells:[{r, c, v, type}]}  (c는 1부터)
  async function setCells(b) {
    const name = APP_SHEETS[b.sheet];
    if (!name) throw fail('고칠 수 없는 탭이에요');
    const cells = Array.isArray(b.cells) ? b.cells : [];
    if (!cells.length) throw fail('고칠 내용이 없어요');
    cells.forEach(x => { if (!(Number(x.r) >= 2) || !(Number(x.c) >= 1)) throw fail('칸 위치가 맞지 않아요'); });
    const gs = await grid(cells.map(x => ({ t: name, r1: Number(x.r), c1: Number(x.c), r2: Number(x.r), c2: Number(x.c) })),
      ['sheets.data.rowData.values.userEnteredValue.formulaValue', 'sheets.data.rowData.values.effectiveFormat.backgroundColor']);
    cells.forEach((x, k) => {
      const c = ((gs[k] || [])[0] || [])[0] || {};
      if (isFormula(c)) throw fail('자동 계산 칸은 고칠 수 없어요');
      if (b.sheet === 'set') {
        const bg = hex(c.effectiveFormat && c.effectiveFormat.backgroundColor, '#ffffff');
        if (Number(x.c) !== 2 || bg !== INPUT_BG) throw fail('직접 입력 칸만 고칠 수 있어요');
      }
    });
    for (const x of cells) {
      let v = x.v;
      if (x.type === 'date' && v) v = serialOf(v);
      else if (x.type === 'num' || x.type === 'pct') v = (v === '' || v === null || v === undefined) ? '' : Number(v);
      await put(name, Number(x.r), Number(x.c), [[v === null || v === undefined ? '' : v]]);
    }
    raw = null;
    return { ok: true, message: '저장했어요' };
  }

  // 보유종목·현금·기타에 한 줄 추가: 비어 있는 첫 줄에 써요 (수식 칸은 그대로, 없으면 2행 수식을 복사)
  async function rowAdd(b) {
    const name = APP_SHEETS[b.sheet];
    if (!name || b.sheet === 'set') throw fail('줄을 더할 수 없는 탭이에요');
    await ensureMeta();
    const [hd] = await grid([{ t: name, r1: 1, c1: 1, r2: 1, c2: Math.min(meta.sheets[name].cols, 26) }], ['sheets.data.rowData.values.formattedValue']);
    const head = (hd[0] || []).map(disp);
    let cols = head.length;
    while (cols > 0 && !head[cols - 1]) cols--;
    const N = 300;
    const [g] = await grid([{ t: name, r1: 2, c1: 1, r2: N, c2: cols }], ['sheets.data.rowData.values.effectiveValue', 'sheets.data.rowData.values.userEnteredValue.formulaValue']);
    let target = 0;
    for (let i = 0; i < N - 1; i++) {
      const r = g[i] || [];
      const isEmpty = Array.from({ length: cols }, (_, j) => r[j] || {}).every(c => { const v = ev(c); return isFormula(c) || empty(v) || v === false; });
      if (isEmpty) { target = i + 2; break; }
    }
    if (!target) throw fail('빈 줄을 찾지 못했어요. 시트에서 정리해 주세요');
    const first = g[0] || [], tr = g[target - 2] || [];
    const sid = sheetId(name);
    const copies = [];
    for (let j = 0; j < cols; j++) {
      if (isFormula(first[j]) && !isFormula(tr[j])) {
        copies.push({ copyPaste: { source: { sheetId: sid, startRowIndex: 1, endRowIndex: 2, startColumnIndex: j, endColumnIndex: j + 1 },
          destination: { sheetId: sid, startRowIndex: target - 1, endRowIndex: target, startColumnIndex: j, endColumnIndex: j + 1 }, pasteType: 'PASTE_NORMAL' } });
      }
    }
    if (copies.length) await batch(copies);
    await setCells({ sheet: b.sheet, cells: (b.cells || []).map(x => ({ r: target, c: x.c, v: x.v, type: x.type })) });
    return { ok: true, row: target, message: '추가했어요' };
  }

  // 보유종목·현금·기타 한 줄 비우기 (수식 칸은 남겨요)
  async function rowClear(b) {
    const name = APP_SHEETS[b.sheet];
    if (!name || b.sheet === 'set') throw fail('비울 수 없는 탭이에요');
    const r = Number(b.r);
    if (!(r >= 2)) throw fail('줄 번호가 없어요');
    await ensureMeta();
    const cols = Math.min(meta.sheets[name].cols, 26);
    const [g] = await grid([{ t: name, r1: r, c1: 1, r2: r, c2: cols }], ['sheets.data.rowData.values.effectiveValue', 'sheets.data.rowData.values.userEnteredValue.formulaValue']);
    const cur = (g[0] || []).concat(Array.from({ length: cols }, () => ({}))).slice(0, cols);
    if (b.check !== undefined && String(ev(cur[0])) !== String(b.check)) throw fail('시트 내용이 바뀌었어요. 새로고침해 주세요');
    // 수식이 아닌 칸만, 붙어 있는 칸끼리 묶어서 비워요
    let j = 0;
    while (j < cols) {
      if (isFormula(cur[j]) || (empty(ev(cur[j])) && !cur[j].effectiveValue)) { j++; continue; }
      const start = j, run = [];
      while (j < cols && !isFormula(cur[j])) { run.push(typeof ev(cur[j]) === 'boolean' ? false : ''); j++; }
      await put(name, r, start + 1, [run]);
    }
    raw = null;
    return { ok: true, message: '지웠어요' };
  }

  /* ── 요청 나누기 ── */
  async function run(action, b = {}) {
    switch (action) {
      case 'app_boot': return boot(b);
      case 'app_ledger': { const R = await readCore(false); return { ok: true, ledger: ledgerOf(R, b.month) }; }
      case 'app_dash': return dash();
      case 'app_sheet': return sheetTable(b.sheet);
      case 'app_add': return add(b);
      case 'app_update': return update(b);
      case 'app_delete': return del(b);
      case 'app_fixed': return fixedToggle(b);
      case 'app_budget': return budgetSet(b);
      case 'app_fixed_add': return fixedAdd(b);
      case 'app_fixed_save': return fixedSave(b);
      case 'app_fixed_end': return fixedEnd(b, false);
      case 'app_fixed_delete': return fixedEnd(b, true);
      case 'app_set': return setCells(b);
      case 'app_row_add': return rowAdd(b);
      case 'app_row_clear': return rowClear(b);
      default: throw fail('알 수 없는 요청이에요: ' + action);
    }
  }

  function reset() { meta = null; raw = null; rawAt = 0; }

  /* ── 앱 저장소 ↔ 시트 ──
   * 가계부는 이제 앱 저장소가 원본이에요. 처음 한 번 시트에서 가져오고, 그 뒤로는 앱의 내용을 시트로 그대로 옮겨 적어요
   * (대시보드 수식이 가계부·고정지출 탭을 읽으니까요). */
  async function readNamed(names) {
    await ensureMeta();
    const nm = meta.named, have = names.filter(k => nm[k] && nm[k].sheet);
    if (!have.length) return {};
    const g = await grid(have.map(k => ({ t: nm[k].sheet, r1: nm[k].r, c1: nm[k].c, r2: nm[k].r, c2: nm[k].c })));
    const out = {};
    have.forEach((k, i) => { out[k] = ev(((g[i] || [])[0] || [])[0]); });
    return out;
  }
  async function readForImport() {
    const R = await readCore(true);
    const n = R.led.length;
    const nm = meta.named;
    const ranges = [{ t: T.led, r1: 2, c1: 6, r2: Math.max(2, n + 1), c2: 6 }];
    const hol = nm.HOLIDAYS && nm.HOLIDAYS.sheet ? { t: nm.HOLIDAYS.sheet, r1: nm.HOLIDAYS.r, c1: nm.HOLIDAYS.c, r2: nm.HOLIDAYS.r2, c2: nm.HOLIDAYS.c } : null;
    if (hol) ranges.push(hol);
    const g = await grid(ranges);
    const rc = vals(g[0]);
    const led = R.led.map((r, i) => { const x = r.slice(); x[5] = ((rc[i] || [])[0]) === true; return x; });
    const holidays = hol ? vals(g[1]).map(r => ymdOf(r[0])).filter(Boolean) : [];
    const card = await readNamed(['CARD_CUTDAY', 'CARD_CUTOFF']);
    return { led, fx: R.fx, cats: R.cats, pays: R.pays, named: Object.assign({}, R.named, card), holidays };
  }
  // 앱 저장소 내용을 가계부·고정지출 탭과 생활비 예산 칸에 그대로 적어요
  async function mirror(d) {
    await ensureMeta();
    const txs = d.tx.filter(t => /^\d{4}-\d{2}-\d{2}$/.test(String(t.d || '')))
      .sort((p, q) => (p.d < q.d ? -1 : p.d > q.d ? 1 : (Number(p.o) || 0) - (Number(q.o) || 0)));
    const rows = txs.map(t => [serialOf(t.d), t.c || '', t.n || '', Number(t.a) || 0, t.p || '', t.rc === true, t.m || '', t.ff === true]);
    let n = rowsOf(T.led);
    const [g] = await grid([{ t: T.led, r1: 2, c1: 1, r2: n, c2: 1 }]);
    let last = 0;
    for (let i = g.length - 1; i >= 0; i--) { if (!empty(ev(g[i][0]))) { last = i + 1; break; } }
    // 앱 쪽이 갑자기 훨씬 적으면 뭔가 잘못된 거라 시트를 지우지 않고 멈춰요 (시트가 백업이에요)
    if (last >= 10 && rows.length < last * 0.7 && !d.force) {
      throw fail('앱의 가계부가 시트보다 많이 적어서(' + rows.length + '건 / 시트 ' + last + '건) 시트 반영을 멈췄어요');
    }
    if (rows.length + 1 > n) {
      await batch([{ appendDimension: { sheetId: sheetId(T.led), dimension: 'ROWS', length: rows.length + 1 - n + 200 } }]);
      meta.sheets[T.led].rows = n = rows.length + 201;
    }
    if (rows.length) await put(T.led, 2, 1, rows);
    if (last > rows.length) {
      const blanks = [];
      for (let i = rows.length; i < last; i++) blanks.push(['', '', '', '', '', false, '', false]);
      await put(T.led, rows.length + 2, 1, blanks);
    }
    const fx = d.fixed.slice().sort((p, q) => (Number(p.o) || 0) - (Number(q.o) || 0));
    if (fx.length > FIXED_ROWS) throw fail('고정비가 ' + FIXED_ROWS + '개를 넘어서 시트에 다 못 적어요');
    const A = [], J = [];
    for (let i = 0; i < FIXED_ROWS; i++) {
      const f = fx[i];
      if (f) {
        A.push([f.n || '', f.c || '', typeof f.a === 'number' ? f.a : (Number(f.a) || ''), f.p || '', Number(f.d) || '', f.s ? ymSerial(f.s) : '', f.e ? ymSerial(f.e) : '', f.stop === true]);
        J.push([f.memo || '', f.kw || '', f.v === true]);
      } else { A.push(['', '', '', '', '', '', '', false]); J.push(['', '', false]); }
    }
    await put(T.fx, 2, 1, A);
    await put(T.fx, 2, 10, J);
    try {
      await batch([{ repeatCell: { range: { sheetId: sheetId(T.fx), startRowIndex: 1, endRowIndex: FIXED_ROWS + 1, startColumnIndex: 5, endColumnIndex: 7 },
        cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm' } } }, fields: 'userEnteredFormat.numberFormat' } }]);
    } catch (e) { /* 서식은 없어도 돼요 */ }
    const lc = meta.named.LIVING_COST;
    if (lc && lc.sheet && d.budget !== undefined && d.budget !== null) await put(lc.sheet, lc.r, lc.c, [[Number(d.budget) || 0]]);
    raw = null;
    return { ok: true, rows: rows.length, fixed: fx.length };
  }

  return { run, setTransport, reset, readNamed, readForImport, mirror, isPg, SID,
           _t: { serialOf, ymdOf, ymOf, ymShift, kindOf, tintOf, hex, A1, colA, colNum } };
})();
if (typeof module !== 'undefined') module.exports = SB;
