/* 테스트용 가짜 Google Sheets 커넥터: get_spreadsheet / update_values / update_spreadsheet
 * '가계부 전체'와 고정지출 I열(이번 달)은 실제 시트 수식을 단순하게 흉내 내요. */
'use strict';
const EPOCH = Date.UTC(1899, 11, 30);
const pad = n => (n < 10 ? '0' : '') + n;
const serial = s => { const [y, m, d] = s.split('-').map(Number); return (Date.UTC(y, m - 1, d) - EPOCH) / 864e5; };
const ymd = v => { const d = new Date(EPOCH + Math.floor(v) * 864e5); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); };
const today = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
function colNum(s) { let n = 0; for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
function parseA1(a) {
  const m = a.match(/^'((?:[^']|'')+)'!([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
  if (!m) throw new Error('bad range ' + a);
  return { t: m[1].replace(/''/g, "'"), c1: colNum(m[2]), r1: +m[3], c2: m[4] ? colNum(m[4]) : colNum(m[2]), r2: m[5] ? +m[5] : +m[3] };
}
const rgb = h => ({ red: parseInt(h.slice(1, 3), 16) / 255, green: parseInt(h.slice(3, 5), 16) / 255, blue: parseInt(h.slice(5, 7), 16) / 255 });

function makeBook() {
  const book = { sheets: {}, named: {}, calls: [] };
  const add = (title, id, rows, cols) => { book.sheets[title] = { id, rows, cols, cells: new Map() }; };
  add('대시보드', 0, 200, 26); add('보유종목', 1, 1000, 26); add('현금·기타', 2, 1000, 26); add('스냅샷', 3, 1000, 26);
  add('설정', 4, 1000, 26); add('가계부', 10, 300, 14); add('가계부 월간', 11, 63, 10); add('고정지출', 12, 60, 14); add('가계부 전체', 13, 3000, 13);
  book.named = { LIVING_COST: ['설정', 31, 2], CARD_PAYDAY: ['설정', 53, 2], CARD_MIN: ['설정', 54, 2], CARD_PERIOD: ['설정', 61, 2] };
  return book;
}
function cell(book, t, r, c) { const s = book.sheets[t]; const k = r + ',' + c; if (!s.cells.has(k)) s.cells.set(k, {}); return s.cells.get(k); }
function setv(book, t, r, c, v, extra) { const x = cell(book, t, r, c); if (v === '' || v === null || v === undefined) delete x.v; else x.v = v; if (extra) Object.assign(x, extra); }
function getv(book, t, r, c) { const x = book.sheets[t].cells.get(r + ',' + c); return x && x.v !== undefined ? x.v : ''; }

/* 계산 칸 */
function cats(book) {
  const out = [];
  for (let r = 2; r <= 40; r++) { const n = getv(book, '설정', r, 12); if (n) out.push({ n, kind: getv(book, '설정', r, 13), fixed: getv(book, '설정', r, 14) }); }
  return out;
}
function recompute(book) {
  const C = {}; cats(book).forEach(c => { C[c.n] = c; });
  const led = [];
  for (let r = 2; r <= book.sheets['가계부'].rows; r++) {
    const d = getv(book, '가계부', r, 1);
    if (d === '') continue;
    led.push([d, getv(book, '가계부', r, 2), getv(book, '가계부', r, 3), getv(book, '가계부', r, 4), getv(book, '가계부', r, 5), getv(book, '가계부', r, 6), getv(book, '가계부', r, 7)]);
  }
  const t = today(), curYm = t.slice(0, 7);
  const fx = [];
  for (let r = 2; r <= 51; r++) {
    const n = getv(book, '고정지출', r, 1);
    if (!n) continue;
    fx.push({ r, n, c: getv(book, '고정지출', r, 2), a: getv(book, '고정지출', r, 3), p: getv(book, '고정지출', r, 4), d: getv(book, '고정지출', r, 5),
              s: getv(book, '고정지출', r, 6), e: getv(book, '고정지출', r, 7), stop: getv(book, '고정지출', r, 8) === true });
  }
  const auto = [];
  fx.forEach(f => {
    if (f.stop || f.s === '') return;
    let ym = ymd(f.s).slice(0, 7);
    const endYm = f.e === '' ? curYm : ymd(f.e).slice(0, 7);
    while (ym <= endYm && ym <= curYm) {
      const day = ym + '-' + pad(Math.min(f.d, 28));
      const hasReal = led.some(r => ymd(r[0]).slice(0, 7) === ym && String(r[2]).trim() === f.n);
      if (!hasReal && day <= t) auto.push([serial(day), f.c, f.n, f.a, f.p, '', '고정지출 자동']);
      const [y, m] = ym.split('-').map(Number); const nd = new Date(Date.UTC(y, m, 1)); ym = nd.getUTCFullYear() + '-' + pad(nd.getUTCMonth() + 1);
    }
    // I열 이번 달 상태
    const day = curYm + '-' + pad(Math.min(f.d, 28));
    const hasReal = led.some(r => ymd(r[0]).slice(0, 7) === curYm && String(r[2]).trim() === f.n);
    setv(book, '고정지출', f.r, 9, hasReal ? '가계부 값 사용' : day <= t ? '✓ ' + Number(curYm.slice(5)) + '/' + Number(day.slice(8)) + ' 반영' : '예정 ' + Number(curYm.slice(5)) + '/' + Number(day.slice(8)), { f: '=status' });
  });
  const all = book.sheets['가계부 전체'];
  all.cells = new Map();
  ['날짜', '카테고리', '내용', '금액', '결제수단', '현금영수증', '메모', '구분', '고정/변동', '결제종류', '결제 예정일', '월', '연말정산'].forEach((h, j) => setv(book, '가계부 전체', 1, j + 1, h));
  led.concat(auto).forEach((r, i) => {
    const c = C[r[1]] || {};
    const row = r.concat([c.kind || '', c.fixed || '', r[4] === '네이버 현대카드' ? '신용' : '현금', '', serial(ymd(r[0]).slice(0, 7) + '-01'), '']);
    row.forEach((v, j) => setv(book, '가계부 전체', i + 2, j + 1, v === false ? '' : v));
  });
}

function fmtValue(x) {
  const v = x.v;
  if (v === undefined) return undefined;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') {
    const nf = x.nf && x.nf.pattern || '';
    if (/yyyy-mm-dd/.test(nf)) return ymd(v);
    if (/yyyy-mm/.test(nf)) return ymd(v).slice(0, 7);
    if (/%/.test(nf)) return (v * 100).toFixed(1) + '%';
    if (/일/.test(nf)) return v + '일';
    return v.toLocaleString('en-US');
  }
  return String(v);
}

function getSpreadsheet(book, input) {
  if (!input.includeGridData) {
    return { content: {
      sheets: Object.entries(book.sheets).map(([title, s]) => ({ properties: { sheetId: s.id, title, gridProperties: { rowCount: s.rows, columnCount: s.cols } } })),
      namedRanges: Object.entries(book.named).map(([name, [t, r, c]]) => ({ name, range: Object.assign({ startRowIndex: r - 1, endRowIndex: r, startColumnIndex: c - 1, endColumnIndex: c }, book.sheets[t].id ? { sheetId: book.sheets[t].id } : {}) }))
    } };
  }
  recompute(book);
  const f = (input.fields || []).join(' ');
  const want = { ev: /effectiveValue/.test(f), fv: /formattedValue/.test(f), uv: /userEnteredValue/.test(f), fmt: /effectiveFormat/.test(f), dv: /dataValidation/.test(f) };
  const bySheet = {};
  input.ranges.forEach(a => {
    const R = parseA1(a);
    const s = book.sheets[R.t];
    if (!s) throw Object.assign(new Error('Unable to parse range'), { code: 'tool_error' });
    const rowData = [];
    let lastContent = -1;
    for (let r = R.r1; r <= Math.min(R.r2, s.rows); r++) {
      const values = [];
      for (let c = R.c1; c <= R.c2; c++) {
        const x = s.cells.get(r + ',' + c) || {};
        const o = {};
        if (want.ev && x.v !== undefined) o.effectiveValue = typeof x.v === 'number' ? { numberValue: x.v } : typeof x.v === 'boolean' ? { boolValue: x.v } : { stringValue: x.v };
        if (want.fv && x.v !== undefined) o.formattedValue = fmtValue(x);
        if (want.uv && x.f) o.userEnteredValue = { formulaValue: x.f };
        if (want.fmt) o.effectiveFormat = { backgroundColor: rgb(x.bg || '#ffffff'), textFormat: { bold: !!x.bold, fontSize: x.fs || 10, foregroundColor: x.fc ? rgb(x.fc) : {} }, numberFormat: x.nf || { type: 'NUMBER' } };
        if (want.dv && x.dv) o.dataValidation = x.dv;
        values.push(o);
      }
      const hasContent = values.some(o => o.effectiveValue || o.formattedValue || o.userEnteredValue || o.dataValidation);
      rowData.push({ values });
      if (hasContent || want.fmt) lastContent = rowData.length - 1;
    }
    const trimmed = rowData.slice(0, lastContent + 1);
    (bySheet[R.t] = bySheet[R.t] || []).push(Object.assign({ rowData: trimmed }, R.r1 > 1 ? { startRow: R.r1 - 1 } : {}, R.c1 > 1 ? { startColumn: R.c1 - 1 } : {}));
  });
  return { content: { sheets: Object.entries(bySheet).map(([title, data]) => ({ properties: { title }, data })) } };
}

function updateValues(book, input) {
  const R = parseA1(input.range);
  input.values.forEach((row, i) => row.forEach((v, j) => {
    if (v === null) return;
    setv(book, R.t, R.r1 + i, R.c1 + j, v);
  }));
  return { content: { updatedRange: input.range, status: 'success' } };
}

function updateSpreadsheet(book, input) {
  const byId = {}; Object.entries(book.sheets).forEach(([t, s]) => { byId[s.id] = t; });
  input.requests.forEach(q => {
    if (q.deleteDimension) {
      const r = q.deleteDimension.range, t = byId[r.sheetId], s = book.sheets[t];
      const n = r.endIndex - r.startIndex, nc = new Map();
      s.cells.forEach((v, k) => { const [rr, cc] = k.split(',').map(Number); if (rr - 1 < r.startIndex) nc.set(k, v); else if (rr - 1 >= r.endIndex) nc.set((rr - n) + ',' + cc, v); });
      s.cells = nc; s.rows -= n;
    } else if (q.appendDimension) {
      book.sheets[byId[q.appendDimension.sheetId]].rows += q.appendDimension.length;
    } else if (q.repeatCell) {
      const r = q.repeatCell.range, t = byId[r.sheetId];
      for (let i = r.startRowIndex; i < r.endRowIndex; i++) for (let j = r.startColumnIndex; j < r.endColumnIndex; j++) cell(book, t, i + 1, j + 1).nf = q.repeatCell.cell.userEnteredFormat.numberFormat;
    } else if (q.copyPaste) {
      const s = q.copyPaste.source, d = q.copyPaste.destination, t = byId[s.sheetId];
      const src = cell(book, t, s.startRowIndex + 1, s.startColumnIndex + 1);
      Object.assign(cell(book, t, d.startRowIndex + 1, d.startColumnIndex + 1), { f: src.f, v: 0 });
    } else throw new Error('unsupported request ' + Object.keys(q)[0]);
  });
  return { content: { status: 'success' } };
}

function fakeTransport(book) {
  return async (tool, input) => {
    book.calls.push(tool);
    if (tool === 'get_spreadsheet') return getSpreadsheet(book, input);
    if (tool === 'update_values') return updateValues(book, input);
    if (tool === 'update_spreadsheet') return updateSpreadsheet(book, input);
    throw Object.assign(new Error('not in manifest: ' + tool), { code: 'not_in_manifest' });
  };
}

/* 시드 데이터 (11~12월, 오늘 기준) */
function seed(book) {
  const S = (t, r, c, v, x) => setv(book, t, r, c, v, x);
  const catRows = [['주거', '지출', '고정'], ['정기결제', '지출', '고정'], ['이자비용', '지출', '고정'], ['식비', '지출', '변동'], ['친구모임', '지출', '변동'],
    ['생활·쇼핑', '지출', '변동'], ['교통', '지출', '변동'], ['건강·운동', '지출', '변동'], ['취미·배움', '지출', '변동'], ['여행', '지출', '변동'],
    ['경조사·선물', '지출', '변동'], ['기타', '지출', '변동'], ['급여', '수입', ''], ['기타수입', '수입', ''], ['투자·저축', '이체', ''], ['계좌이동', '이체', ''], ['대출상환', '이체', '']];
  catRows.forEach((r, i) => { S('설정', i + 2, 12, r[0]); S('설정', i + 2, 13, r[1]); if (r[2]) S('설정', i + 2, 14, r[2]); S('설정', i + 2, 15, r[0] + ' 설명'); });
  [['네이버 현대카드', '신용'], ['신한 체크', '체크'], ['현금', '현금']].forEach((r, i) => { S('설정', i + 2, 17, r[0]); S('설정', i + 2, 18, r[1]); });
  // 설정 A:C (머리글, 섹션, 입력 칸)
  S('설정', 1, 1, '항목'); S('설정', 1, 2, '값'); S('설정', 1, 3, '설명');
  S('설정', 2, 1, '목표 금융자산'); S('설정', 2, 2, 1000000000, { bg: '#fff8e0', nf: { type: 'NUMBER', pattern: '#,##0' } }); S('설정', 2, 3, '금융자산 기준');
  S('설정', 3, 1, '기대 연수익률'); S('설정', 3, 2, 0.1, { bg: '#fff8e0', nf: { type: 'PERCENT', pattern: '0.0%' } });
  S('설정', 4, 1, '계산값 (자동)');
  S('설정', 5, 1, '월 수익률'); S('설정', 5, 2, 0.00797, { f: '=x', nf: { type: 'PERCENT', pattern: '0.000%' } });
  S('설정', 6, 1, 'ISA 유형'); S('설정', 6, 2, '서민형', { bg: '#fff8e0', dv: { condition: { type: 'ONE_OF_LIST', values: [{ userEnteredValue: '서민형' }, { userEnteredValue: '일반형' }] } } });
  S('설정', 7, 1, '목표 시작일'); S('설정', 7, 2, serial('2026-10-22'), { bg: '#fff8e0', nf: { type: 'DATE', pattern: 'yyyy-mm-dd' } });
  S('설정', 31, 1, '한 달 생활비 예산'); S('설정', 31, 2, 500000, { bg: '#fff8e0', nf: { type: 'NUMBER', pattern: '#,##0' } });
  S('설정', 53, 1, '현대카드 결제일'); S('설정', 53, 2, 1, { bg: '#fff8e0', nf: { type: 'NUMBER', pattern: '0"일"' } });
  S('설정', 54, 1, '현대카드 전월실적 기준'); S('설정', 54, 2, 300000, { bg: '#fff8e0' });
  S('설정', 61, 1, '현대카드 이용기간'); S('설정', 61, 2, '전전월 20일 ~ 전월 19일', { f: '=x' });
  S('설정', 67, 1, '비밀키'); S('설정', 67, 2, 'secret');
  // 가계부
  const ym = today().slice(0, 7);
  const [y, m] = ym.split('-').map(Number);
  const prevYm = m === 1 ? (y - 1) + '-12' : y + '-' + pad(m - 1);
  const rows = [
    [prevYm + '-05', '식비', '코스트코', 100000, '네이버 현대카드', '', '앱 입력'],
    [prevYm + '-10', '친구모임', '친구모임(친구A,친구B)', 120000, '네이버 현대카드', '', '앱 입력'],
    [prevYm + '-12', '식비', '메가커피', 2000, '신한 체크', '', '앱 입력'],
    [prevYm + '-20', '정기결제', '넷플릭스', 13500, '네이버 현대카드', '', '앱 입력', true],
    [prevYm + '-25', '급여', '급여', 3000000, '현금', '', '급여 입금'],
    [ym + '-01', '식비', '채소 (쿠팡)', 60000, '신한 체크', '', '앱 입력'],
    [ym + '-01', '', '카카오페이', 10000, '현금', '', '계좌이체 · 내용을 적어 주세요 (식비?)'],
    [ym + '-01', '교통', '택시', 21700, '네이버 현대카드', '', '문자 자동 · 확인 필요']
  ];
  rows.forEach((r, i) => {
    S('가계부', i + 2, 1, serial(r[0]), { nf: { type: 'DATE', pattern: 'yyyy-mm-dd (ddd)' } });
    for (let j = 1; j < 7; j++) S('가계부', i + 2, j + 1, r[j]);
    S('가계부', i + 2, 8, r[7] === true);
  });
  for (let r = rows.length + 2; r <= 300; r++) S('가계부', r, 6, false, { dv: { condition: { type: 'BOOLEAN' } } });   // 빈 줄도 체크박스 FALSE
  // 고정지출
  const fxRows = [
    ['넷플릭스', '정기결제', 13500, '네이버 현대카드', 20, serial(prevYm + '-01'), '', false, '', '가계부 5행에서 등록 (11/20)', '넷플릭스', false],
    ['자동차보험 (퍼마일)', '정기결제', 70200, '네이버 현대카드', 10, serial(prevYm + '-01'), '', false, '', '앱에서 등록', '', true],
    ['관리비', '주거', 180000, '현금', 28, serial(prevYm + '-01'), '', false, '', '앱에서 등록', '', true],
    ['급여', '급여', 3000000, '현금', 25, serial(prevYm + '-01'), '', false, '', '', '', false]
  ];
  fxRows.forEach((r, i) => r.forEach((v, j) => { if (j !== 8) S('고정지출', i + 2, j + 1, v === '' ? '' : v, j === 5 || j === 6 ? { nf: { type: 'DATE', pattern: 'yyyy-mm' } } : null); }));
  for (let r = 2; r <= 51; r++) if (getv(book, '고정지출', r, 12) === '') S('고정지출', r, 12, false);
  // 대시보드
  S('대시보드', 2, 2, '나의 파이어 대시보드', { fs: 18, bold: true, fc: '#1f395f' });
  S('대시보드', 3, 2, '기준 오늘', { fs: 9, fc: '#6b7180' });
  S('대시보드', 5, 2, '①  10억 진행률', { bg: '#eaeff7', bold: true });
  S('대시보드', 6, 2, '현재 금융자산', { bg: '#f4f6f8' }); S('대시보드', 6, 3, '100,000,000원', { bold: true }); S('대시보드', 6, 4, '목표', { bg: '#f4f6f8' }); S('대시보드', 6, 5, '1,000,000,000원', { bold: true });
  S('대시보드', 7, 2, '진행률', { bg: '#f4f6f8' }); S('대시보드', 7, 3, '10.0%', { bold: true, fc: '#248a3d' });
  S('대시보드', 9, 2, '계좌', { bg: '#e9edf5', bold: true }); S('대시보드', 9, 3, '레버리지', { bg: '#e9edf5', bold: true });
  S('대시보드', 10, 2, 'ISA', { bg: '#f4f6f8', bold: true }); S('대시보드', 10, 3, '0원');
  [[serial('2026-11-01'), 90000000, 80000000], [serial('2026-12-01'), 100000000, 82000000]].forEach((r, i) => r.forEach((v, j) => S('스냅샷', i + 2, j + 1, v)));
  // 보유종목
  ['계좌', '계좌유형', '종목명', '티커', '통화', '구분', '수량', '평균단가', '평가금액(원)'].forEach((h, j) => S('보유종목', 1, j + 1, h));
  [['ISA', 'ISA', '예시 레버리지 ETF', 'KRX:000000', 'KRW', '레버리지', 10, 10000], ['종합', '일반', '예시 해외 ETF', 'NYSEARCA:XXX', 'USD', '레버리지', 5, 100]].forEach((r, i) => {
    r.forEach((v, j) => S('보유종목', i + 2, j + 1, v, j === 1 ? { dv: { condition: { type: 'ONE_OF_RANGE', values: [{ userEnteredValue: "='설정'!$L$2:$L$4" }] } } } : null));
    S('보유종목', i + 2, 9, 1000000 * (i + 1), { f: '=G*H' });
  });
  for (let r = 4; r <= 20; r++) S('보유종목', r, 9, 0, { f: '=G*H' });
  // 현금·기타
  ['항목', '구분', '금액(원)', '목표 집계 포함', '반영 금액', '메모'].forEach((h, j) => S('현금·기타', 1, j + 1, h));
  [['예시 통장', '현금성', 10000000, true, '잔액'], ['예시 대출', '부채', 50000000, false, '']].forEach((r, i) => {
    S('현금·기타', i + 2, 1, r[0]); S('현금·기타', i + 2, 2, r[1]); S('현금·기타', i + 2, 3, r[2]); S('현금·기타', i + 2, 4, r[3], { dv: { condition: { type: 'BOOLEAN' } } });
    S('현금·기타', i + 2, 5, i ? -r[2] : r[2], { f: '=IF(...)' }); if (r[4]) S('현금·기타', i + 2, 6, r[4]);
  });
  for (let r = 4; r <= 16; r++) { S('현금·기타', r, 4, false, { dv: { condition: { type: 'BOOLEAN' } } }); S('현금·기타', r, 5, '', { f: '=IF(...)' }); }
  return book;
}

module.exports = { makeBook, seed, fakeTransport, getv, serial, ymd, today };
