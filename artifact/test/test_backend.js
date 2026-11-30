'use strict';
const assert = require('assert');
const SB = require('../backend.js');
const F = require('./fake_sheets.js');

const book = F.seed(F.makeBook());
SB.setTransport(F.fakeTransport(book));
const T = F.today(), ym = T.slice(0, 7);
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); pass++; };

(async () => {
  // 1. boot
  let j = await SB.run('app_boot', {});
  ok(j.ok, 'boot ok');
  eq(j.cats.length, 17, 'cats');
  eq(j.pays.map(p => p.name), ['네이버 현대카드', '신한 체크', '현금'], 'pays');
  eq(j.ledger.month, ym, 'month');
  ok(j.ledger.rows.length >= 3, 'rows this month');
  eq(j.pending.map(p => p.n), ['카카오페이', '택시'], 'pending (blank cat + 확인 필요)');
  eq(j.pending[0].guess, '식비', 'guess from memo');
  ok(j.pending[0].pg === true, 'kakao pay is PG');
  eq(j.budget.amount, 500000, 'budget amount');
  eq(j.card.payday, 1, 'card payday');
  ok(j.fixed.some(f => f.n === '자동차보험 (퍼마일)' && f.v === true), 'var fixed listed');
  ok(j.ledger.prevCat['식비'] === 102000, 'prevCat 식비 ' + j.ledger.prevCat['식비']);
  const netflixAuto = j.ledger.rows.find(r => r.n === '넷플릭스');
  ok(!netflixAuto || netflixAuto.fx, 'netflix auto row (if due) is fx');
  console.log('boot ok · calls', book.calls.length);

  // 2. add → appended after last row; var fixed learns
  book.calls = [];
  j = await SB.run('app_add', { d: T, c: '정기결제', n: '자동차보험 (퍼마일)', a: 68000, p: '네이버 현대카드' });
  eq(j.row, 10, 'appended at row 10');
  eq(F.getv(book, '가계부', 10, 3), '자동차보험 (퍼마일)', 'name written');
  eq(F.getv(book, '가계부', 10, 7), '앱 입력', 'memo default');
  eq(F.getv(book, '고정지출', 3, 3), 68000, 'var fixed learned amount');
  ok(/예상 금액/.test(j.message), 'message mentions learned');
  console.log('add ok · calls', book.calls.join(','));

  // 3. classify pending (blank cat) → category set; 확인 필요 stripped
  j = await SB.run('app_update', { r: 8, check: { d: T, a: 10000 }, f: { c: '식비' } });
  eq(F.getv(book, '가계부', 8, 2), '식비', 'classified');
  j = await SB.run('app_update', { r: 9, check: { d: T, a: 21700 }, f: { c: '교통' } });
  eq(F.getv(book, '가계부', 9, 7), '문자 자동', 'strip 확인 필요');
  await assert.rejects(SB.run('app_update', { r: 9, check: { d: T, a: 999 }, f: { c: '교통' } }), /바뀌었어요/);
  pass++;
  j = await SB.run('app_boot', {});
  eq(j.pending.length, 0, 'no pending after classify');

  // 4. fixed toggle on → 고정지출 row added; off → removed
  j = await SB.run('app_fixed', { r: 8, check: { d: T, a: 10000 }, on: true, v: true });
  ok(j.on === true, 'toggle on');
  eq(F.getv(book, '가계부', 8, 8), true, 'H flag set');
  eq(F.getv(book, '고정지출', 6, 1), '카카오페이', 'fixed row added at first empty');
  eq(F.getv(book, '고정지출', 6, 10).startsWith('가계부 8행에서 등록'), true, 'mark memo');
  eq(F.getv(book, '고정지출', 6, 12), true, 'var flag');
  // rename toggled row → fixed name follows
  j = await SB.run('app_update', { r: 8, check: { d: T, a: 10000 }, f: { n: '점심 정기' } });
  eq(F.getv(book, '고정지출', 6, 1), '점심 정기', 'syncFixedName');
  j = await SB.run('app_fixed', { r: 8, check: { d: T, a: 10000 }, on: false });
  ok(j.on === false, 'toggle off');
  eq(F.getv(book, '고정지출', 6, 1), '', 'fixed row removed');
  eq(F.getv(book, '가계부', 8, 8), false, 'H cleared');

  // 5. fixed save: non-var amount change for item started last month → split
  j = await SB.run('app_boot', {});
  const nf = j.fixed.find(f => f.n === '넷플릭스');
  j = await SB.run('app_fixed_save', { i: nf.i, check: { n: '넷플릭스' }, f: { a: 17000 } });
  ok(/이번 달부터/.test(j.message), 'split message');
  ok(F.getv(book, '고정지출', 2, 7) !== '', 'old row ended');
  eq(F.getv(book, '고정지출', j.i, 3), 17000, 'new row amount');
  // var item: in-place
  const vf = (await SB.run('app_boot', {})).fixed.find(f => f.n === '관리비');
  j = await SB.run('app_fixed_save', { i: vf.i, check: { n: '관리비' }, f: { a: 190000 } });
  eq(F.getv(book, '고정지출', vf.i, 3), 190000, 'var in-place');
  // end + undo
  j = await SB.run('app_fixed_end', { i: vf.i, check: { n: '관리비' } });
  ok(j.end, 'ended ' + j.end);
  j = await SB.run('app_fixed_end', { i: vf.i, check: { n: '관리비' }, undo: true });
  eq(F.getv(book, '고정지출', vf.i, 7), '', 'undo clears end');
  // add + hard delete
  j = await SB.run('app_fixed_add', { n: '헬스장', c: '정기결제', a: 50000, p: '신한 체크', d: 28 });
  const hi = j.i;
  eq(F.getv(book, '고정지출', hi, 1), '헬스장', 'fixed add');
  await assert.rejects(SB.run('app_fixed_add', { n: '헬스장', c: '정기결제', a: 1, p: '', d: 1 }), /이미/); pass++;
  j = await SB.run('app_fixed_delete', { i: hi, check: { n: '헬스장' } });
  ok(j.deleted, 'hard deleted');
  eq(F.getv(book, '고정지출', hi, 1), '', 'row cleared');

  // 6. budget
  j = await SB.run('app_budget', { amount: 650000 });
  eq(F.getv(book, '설정', 31, 2), 650000, 'budget written');

  // 7. delete row → rows shift
  const before = F.getv(book, '가계부', 10, 3);
  j = await SB.run('app_delete', { r: 9, check: { d: T, a: 21700 } });
  eq(F.getv(book, '가계부', 9, 3), before, 'row shifted up after delete');

  // 8. ledger other month (cached read)
  j = await SB.run('app_ledger', { month: (await SB.run('app_boot', {})).ledger.month });
  ok(j.ledger.rows.length > 0, 'ledger month');

  // 9. dash
  j = await SB.run('app_dash', {});
  eq(j.rows[1][0], { v: '나의 파이어 대시보드', k: 'title' }, 'title kind');
  eq(j.rows[4][0].k, 'sec', 'sec kind');
  eq(j.rows[5][0].k, 'lab', 'lab kind');
  eq(j.rows[5][1].k, 'val', 'val kind');
  eq(j.rows[6][1].t, 'green', 'tint green');
  eq(j.rows[8][0].k, 'th', 'th kind');
  eq(j.rows[2][0].k, 'sub', 'sub kind');
  eq(j.snap.length, 2, 'snap');

  // 10. sheets
  j = await SB.run('app_sheet', { sheet: 'hold' });
  eq(j.head.length, 9, 'hold head');
  eq(j.rows.length, 2, 'hold rows (formula-only rows skipped)');
  ok(j.formula[8] === true && j.formula[0] === false, 'formula flags');
  eq(j.opts[1], ['주거', '정기결제', '이자비용'], 'range opts');
  j = await SB.run('app_sheet', { sheet: 'cash' });
  eq(j.rows.length, 2, 'cash rows');
  eq(j.opts[3], 'bool', 'bool opt');
  j = await SB.run('app_row_add', { sheet: 'cash', cells: [{ c: 1, v: '새마을금고 예금', type: 'text' }, { c: 3, v: '30000000', type: 'num' }, { c: 4, v: true, type: 'text' }] });
  eq(j.row, 4, 'row add target');
  eq(F.getv(book, '현금·기타', 4, 3), 30000000, 'num written');
  await assert.rejects(SB.run('app_set', { sheet: 'cash', cells: [{ r: 4, c: 5, v: 1, type: 'num' }] }), /자동 계산/); pass++;
  j = await SB.run('app_row_clear', { sheet: 'cash', r: 4, check: '새마을금고 예금' });
  eq(F.getv(book, '현금·기타', 4, 1), '', 'row cleared');
  eq(F.getv(book, '현금·기타', 4, 4), false, 'bool cleared to false');
  ok(F.getv(book, '현금·기타', 4, 5) !== undefined, 'formula kept');
  j = await SB.run('app_sheet', { sheet: 'set' });
  const labels = j.items.map(x => x.label || x.sec);
  ok(labels.indexOf('비밀키') < 0, 'secret hidden');
  const pctItem = j.items.find(x => x.label === '기대 연수익률');
  eq([pctItem.type, pctItem.edit], ['pct', true], 'pct editable');
  eq(j.items.find(x => x.label === 'ISA 유형').type, 'opt', 'opt type');
  eq(j.items.find(x => x.label === '목표 시작일').v, '2026-10-22', 'date value');
  ok(j.items.find(x => x.label === '월 수익률').edit === false, 'formula not editable');
  eq(j.items.find(x => x.sec === '계산값 (자동)').sec, '계산값 (자동)', 'section');
  j = await SB.run('app_set', { sheet: 'set', cells: [{ r: 3, c: 2, v: 0.08, type: 'pct' }] });
  eq(F.getv(book, '설정', 3, 2), 0.08, 'set pct');
  await assert.rejects(SB.run('app_set', { sheet: 'set', cells: [{ r: 5, c: 2, v: 1, type: 'num' }] }), /자동 계산|직접 입력/); pass++;

  console.log('ALL PASS', pass);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
