// 브라우저에서 가짜 커넥터로 화면 전체를 한 번 돌려 봐요
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const OUT = process.argv[2];
const page0 = fs.readFileSync(path.join(__dirname, '../dist/my-assets.html'), 'utf8');
const wrap = b => '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"><style>:root{padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)}body{margin:0}[hidden]{display:none!important}</style></head><body>' + b + '</body></html>';
fs.writeFileSync(OUT + '/page.html', wrap(page0));
const fake = fs.readFileSync(path.join(__dirname, 'fake_sheets.js'), 'utf8').replace("'use strict';", '').replace(/module\.exports = (\{[^}]*\});/, 'window.FAKE = $1;');
const fakeDb = fs.readFileSync(path.join(__dirname, 'fake_db.js'), 'utf8').replace("'use strict';", '').replace("if (typeof module !== 'undefined') module.exports = { makeDb };", 'window.FAKEDB = { makeDb };');
const errs = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function open(browser, mode, scheme = 'light') {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme });
  const page = await ctx.newPage();
  page.on('pageerror', e => errs.push(mode + ' pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push(mode + ' console: ' + m.text()); });
  if (mode !== 'nomcp') {
    await page.addInitScript(fake);
    await page.addInitScript(fakeDb);
    await page.addInitScript(m => {
      const book = window.FAKE.seed(window.FAKE.makeBook());
      window.BOOK = book;
      const tr = window.FAKE.fakeTransport(book);
      const mcp = { callTool: async (server, tool, input) => {
        if (m === 'noconn') throw { code: 'server_not_connected', message: 'no connector' };
        await new Promise(r => setTimeout(r, 30));
        return { payload: await tr(tool, JSON.parse(JSON.stringify(input))) };
      } };
      const D = window.FAKEDB.makeDb();
      window.DB = D;
      window.claude = { use: name => Promise.resolve(name === 'mcp' ? mcp : name === 'db' ? D.db : null) };
    }, mode);
  }
  await page.goto('file://' + OUT + '/page.html');
  return { ctx, page };
}

(async () => {
  const browser = await chromium.launch();
  // 1) 정상 흐름
  let { ctx, page } = await open(browser, 'ok');
  await page.waitForSelector('#tabs:not(.hidden)', { timeout: 8000 });
  await page.waitForSelector('.pad-keys');
  await page.screenshot({ path: OUT + '/1-add.png' });
  for (const k of ['5', '0', '0', '0']) await page.click(`.pad-keys button[aria-label="${k}"]`);
  await page.click('.chips.cats >> text=식비');
  await page.fill('input.name', '점심 테스트');
  await page.click('button.save');
  await page.waitForSelector('#toast.in');
  console.log('toast:', await page.textContent('#toast'));
  let row = await page.evaluate(() => [...window.DB.docs.entries()].filter(([k, v]) => k.startsWith('tx/') && v.n === '점심 테스트').length);
  console.log('added in db', row);
  await sleep(5500);
  row = await page.evaluate(() => { const b = window.BOOK; for (let r = 2; r < 40; r++) { const c = b.sheets['가계부'].cells.get(r + ',3'); if (c && c.v === '점심 테스트') return r; } return 0; });
  console.log('mirrored to sheet row', row);
  // 매달 토글로 저장
  for (const k of ['1', '3', '5', '0', '0']) await page.click(`.pad-keys button[aria-label="${k}"]`);
  await page.click('button.toggle-pill.monthly');
  await page.fill('input.name', '헬스장');
  await page.click('button.save');
  await sleep(1200);
  const fx = await page.evaluate(() => [...window.DB.docs.entries()].filter(([k, v]) => k.startsWith('fixed/') && v.n === '헬스장').map(([k, v]) => v.c));
  console.log('fixed row', JSON.stringify(fx));
  // 가계부
  await page.click('#tabs button[data-tab="ledger"]');
  await page.waitForSelector('.month-nav');
  await sleep(1500);
  await page.screenshot({ path: OUT + '/2-ledger.png', fullPage: true });
  const pend = await page.$$eval('.list.pend .row', els => els.length);
  console.log('pending cards', pend);
  if (pend) { await page.click('.list.pend .row >> nth=0 >> .chip.on'); await sleep(1500); }
  const pend2 = await page.$$eval('.list.pend .row', els => els.length);
  console.log('pending after classify', pend2);
  // 삭제 (확인 시트)
  await page.click('.list .row.ind >> text=점심 테스트');
  await page.waitForSelector('.sheet.in');
  await page.click('.sheet.in button.danger');
  await sleep(400);
  await page.click('.sheet.in >> nth=-1 >> button.r');
  await sleep(1500);
  row = await page.evaluate(() => [...window.DB.docs.entries()].filter(([k, v]) => k.startsWith('tx/') && v.n === '점심 테스트').length);
  console.log('after delete in db', row, 'toast:', await page.textContent('#toast'));
  // 분석
  await page.click('#tabs button[data-tab="ana"]');
  await page.waitForSelector('.ana-sum', { timeout: 8000 });
  await page.click('.ana .grp >> nth=0 >> .row');
  await page.screenshot({ path: OUT + '/3-ana.png', fullPage: true });
  // 대시보드·자산·설정
  await page.click('#tabs button[data-tab="dash"]'); await page.waitForSelector('.dash h1', { timeout: 8000 });
  await page.screenshot({ path: OUT + '/4-dash.png' });
  await page.click('#tabs button[data-tab="assets"]'); await page.waitForSelector('.sum', { timeout: 8000 });
  await page.screenshot({ path: OUT + '/5-assets.png' });
  await page.click('#tabs button[data-tab="settings"]'); await page.waitForSelector('.section-title >> text=앱', { timeout: 8000 });
  await sleep(800);
  await page.screenshot({ path: OUT + '/6-settings.png', fullPage: true });
  const hscroll = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  console.log('horizontal scroll', hscroll);
  await ctx.close();
  // 다크
  ({ ctx, page } = await open(browser, 'ok', 'dark'));
  await page.waitForSelector('#tabs:not(.hidden)', { timeout: 8000 });
  await page.click('#tabs button[data-tab="ana"]');
  await page.waitForSelector('.ana-sum', { timeout: 8000 });
  await page.screenshot({ path: OUT + '/7-ana-dark.png', fullPage: true });
  await ctx.close();
  // 커넥터 없음
  ({ ctx, page } = await open(browser, 'noconn'));
  await page.waitForSelector('.welcome button.save', { timeout: 8000 });
  console.log('noconn:', (await page.textContent('.welcome')).slice(0, 120));
  await page.screenshot({ path: OUT + '/8-noconn.png' });
  await ctx.close();
  ({ ctx, page } = await open(browser, 'nomcp'));
  await sleep(500);
  console.log('nomcp:', (await page.textContent('.welcome')).slice(0, 80));
  await ctx.close();
  await browser.close();
  console.log('ERRORS', errs.length ? errs.join('\n') : 'none');
})().catch(e => { console.error('SMOKE FAIL', e); process.exit(1); });
