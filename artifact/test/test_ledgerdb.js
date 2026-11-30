'use strict';
const assert = require('assert');
global.SB = require('../backend.js');
const LDB = require('../ledgerdb.js');
const F = require('./fake_sheets.js');
const { makeDb } = require('./fake_db.js');

const book = F.seed(F.makeBook());
SB.setTransport(F.fakeTransport(book));
const D = makeDb();
let changes = 0;
LDB.init(D.db, () => { changes++; });
const T = F.today(), ym = T.slice(0, 7);
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); pass++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const docsIn = c => [...D.docs.keys()].filter(k => k.startsWith(c + '/'));

(async () => {
  await LDB.ready();
  ok(await LDB.needsImport(), 'needs import on empty db');
  let prog = [];
  await LDB.importFromSheet((d, t) => prog.push(d + '/' + t));
  await wait(20);
  eq(docsIn('tx').length, 8, 'imported tx');
  eq(docsIn('fixed').length, 4, 'imported fixed');
  const cfg = D.docs.get('config/app');
  eq(cfg.cats.length, 17, 'cats');
  eq([cfg.budget, cfg.card.payday, cfg.card.min], [500000, 1, 300000], 'budget/card');
  ok(prog[prog.length - 1] === '12/12', 'progress ' + prog[prog.length - 1]);
  ok(!(await LDB.needsImport()), 'no import after');

  // boot
  let j = await LDB.run('app_boot', {});
  eq(j.pending.map(p => p.n), ['카카오페이', '택시'], 'pending');
  eq(j.pending[0].guess, '식비', 'guess');
  eq(j.ledger.month, ym, 'month');
  eq(j.ledger.prevCat['식비'], 102000, 'prevCat 식비');
  ok(j.ledger.prevCat['정기결제'] === 13500 + 70200, 'prevCat 정기결제 incl auto ' + j.ledger.prevCat['정기결제']);
  eq(j.ledger.prevCat['주거'], 180000, 'auto 관리비 last month');
  ok(j.fixed.find(f => f.n === '넷플릭스').st.startsWith('예정') || j.fixed.find(f => f.n === '넷플릭스').st.startsWith('✓'), 'status');
  eq(j.budget.amount, 500000, 'budget');
  const L = (await LDB.run('app_ledger', { month: F.ymd(F.serial(ym + '-01') - 40).slice(0, 7) })).ledger;
  ok(Array.isArray(L.rows), 'old month query ok');

  // add + var learn
  j = await LDB.run('app_add', { d: T, c: '정기결제', n: '자동차보험 (퍼마일)', a: 68000, p: '네이버 현대카드' });
  ok(/예상 금액/.test(j.message), 'learned msg');
  await wait(10);
  eq(D.docs.get('fixed/impf003').a, 68000, 'var learned');
  const newId = j.row;
  j = await LDB.run('app_boot', {});
  ok(j.ledger.rows.some(r => r.r === newId && r.g === '지출' && r.fv === '고정'), 'new row in ledger');
  ok(j.fixed.find(f => f.n === '자동차보험 (퍼마일)').st === '가계부 값 사용', 'status uses ledger value');

  // classify pending
  await LDB.run('app_update', { r: 'imp00008', check: { d: T, a: 10000 }, f: { c: '식비' } });
  await LDB.run('app_update', { r: 'imp00009', check: { d: T, a: 21700 }, f: { c: '교통' } });
  await wait(10);
  eq(D.docs.get('tx/imp00009').m, '문자 자동', 'strip 확인 필요');
  j = await LDB.run('app_boot', {});
  eq(j.pending.length, 0, 'no pending');
  await assert.rejects(LDB.run('app_update', { r: 'imp00009', check: { d: T, a: 1 }, f: { c: '교통' } }), /바뀌었어요/); pass++;

  // toggle on → rename → off
  j = await LDB.run('app_fixed', { r: 'imp00008', check: { d: T, a: 10000 }, on: true, v: true });
  await wait(10);
  let fx = [...D.docs.entries()].filter(([k, v]) => k.startsWith('fixed/') && v.src === 'imp00008');
  eq(fx.length, 1, 'fixed created from tx');
  eq(fx[0][1].v, true, 'var flag');
  await LDB.run('app_update', { r: 'imp00008', check: { d: T, a: 10000 }, f: { n: '점심 정기' } });
  await wait(10);
  eq(D.docs.get(fx[0][0]).n, '점심 정기', 'rename follows');
  j = await LDB.run('app_fixed', { r: 'imp00008', check: { d: T, a: 10000 }, on: false });
  await wait(10);
  ok(!D.docs.has(fx[0][0]), 'fixed removed on toggle off');
  eq(D.docs.get('tx/imp00008').ff, false, 'ff cleared');

  // fixed save split / var in place / end / undo / add / delete
  j = await LDB.run('app_boot', {});
  const nf = j.fixed.find(f => f.n === '넷플릭스');
  j = await LDB.run('app_fixed_save', { i: nf.i, check: { n: '넷플릭스' }, f: { a: 17000 } });
  ok(/이번 달부터/.test(j.message), 'split');
  await wait(10);
  ok(D.docs.get('fixed/' + nf.i).e !== '', 'old ended');
  eq(D.docs.get('fixed/' + j.i).a, 17000, 'new amount');
  j = await LDB.run('app_boot', {});
  const gw = j.fixed.find(f => f.n === '관리비');
  await LDB.run('app_fixed_save', { i: gw.i, check: { n: '관리비' }, f: { a: 190000 } });
  await wait(10);
  eq(D.docs.get('fixed/' + gw.i).a, 190000, 'var in place');
  j = await LDB.run('app_fixed_end', { i: gw.i, check: { n: '관리비' } });
  ok(j.end, 'ended');
  await LDB.run('app_fixed_end', { i: gw.i, check: { n: '관리비' }, undo: true });
  await wait(10);
  eq(D.docs.get('fixed/' + gw.i).e, '', 'undo');
  j = await LDB.run('app_fixed_add', { n: '헬스장', c: '정기결제', a: 50000, p: '신한 체크', d: 28 });
  const hid = j.i;
  await wait(10);
  await assert.rejects(LDB.run('app_fixed_add', { n: '헬스장', c: '정기결제', a: 1, p: '', d: 1 }), /이미/); pass++;
  j = await LDB.run('app_fixed_delete', { i: hid, check: { n: '헬스장' } });
  ok(j.deleted && !D.docs.has('fixed/' + hid), 'hard delete');

  // budget, delete
  await LDB.run('app_budget', { amount: 650000 });
  await wait(10);
  eq(D.docs.get('config/app').budget, 650000, 'budget saved');
  j = await LDB.run('app_delete', { r: newId, check: { d: T, a: 68000 } });
  ok(!D.docs.has('tx/' + newId), 'deleted');

  // sheet mirror
  await LDB.runSync();
  ok(LDB.syncInfo.state === 'ok', 'sync ok ' + LDB.syncInfo.err);
  const nTx = docsIn('tx').length;
  let sheetRows = 0;
  for (let r = 2; r < 300; r++) if (F.getv(book, '가계부', r, 1) !== '') sheetRows = r - 1;
  eq(sheetRows, nTx, 'sheet ledger rows = db tx');
  eq(F.getv(book, '가계부', 2, 3), '코스트코', 'oldest first');
  let fxNames = [];
  for (let r = 2; r <= 51; r++) { const v = F.getv(book, '고정지출', r, 1); if (v) fxNames.push(v); }
  eq(fxNames.length, docsIn('fixed').length, 'sheet fixed rows = db fixed');
  eq(F.getv(book, '설정', 31, 2), 650000, 'LIVING_COST mirrored');
  ok(D.docs.get('config/sync').syncedAt > 0, 'syncedAt');
  // 보호: 앱 쪽이 갑자기 비면 시트를 지우지 않아요
  for (let r = 0; r < 12; r++) await LDB.run('app_add', { d: T, c: '식비', n: 'x' + r, a: 1000, p: '현금' });
  await LDB.runSync();
  const ids = docsIn('tx');
  for (const k of ids.slice(0, ids.length - 2)) D.docs.delete(k);
  await LDB.runSync();
  eq(LDB.syncInfo.state, 'err', 'guard stops mirror');
  ok(F.getv(book, '가계부', 15, 3) !== '', 'sheet kept');
  console.log('ALL PASS', pass, 'changes', changes);
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
