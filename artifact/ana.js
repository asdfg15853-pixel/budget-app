/* ───────────── ③ 분석: 생활비가 어디로 갔는지 ─────────────
 * 고정비(정기결제·주거·이자 등)는 빼고, 생활비만 덩어리로 묶어서 봐요.
 * 식비는 가게 이름으로 장보기·외식·카페로 나눠요.
 */
const ANA_GROUPS = [
  { k: 'groc', name: '장보기', icon: '🛒', color: 'var(--g1)' },
  { k: 'eat', name: '외식·배달', icon: '🍜', color: 'var(--g2)' },
  { k: 'cafe', name: '카페·편의점', icon: '☕', color: 'var(--g3)' },
  { k: 'people', name: '사람 만나는 돈', icon: '🍻', color: 'var(--g4)' },
  { k: 'shop', name: '생활·쇼핑', icon: '🛍️', color: 'var(--g5)' },
  { k: 'move', name: '교통', icon: '🚇', color: 'var(--g6)' },
  { k: 'etc', name: '그 외', icon: '📦', color: 'var(--g7)' }
];
const RX_DELIV = /쿠팡이츠|배달의민족|배민|우아한형제|요기요|땡겨요/;
const RX_CAFE = /커피|카페|cafe|coffee|스타벅스|메가|매머드|빽다방|컴포즈|이디야|투썸|셀렉토|폴바셋|할리스|공차|블루보틀|GS25|씨유|\bCU\b|세븐일레븐|이마트24|편의점|미니스톱|베이커리|파리바게뜨|뚜레쥬르|던킨/i;
const RX_GROC = /쿠팡|코스트코|트레이더스|이마트|홈플러스|롯데마트|마트|하나로|컬리|오아시스|노브랜드|정육|시장|장보기|닭가슴살|식자재|반찬/;

function anaGroup(r) {
  if (r.c === '식비') {
    const n = r.n || '';
    if (RX_DELIV.test(n)) return 'eat';
    if (RX_CAFE.test(n)) return 'cafe';
    if (RX_GROC.test(n) || RX_GROC.test(r.m || '')) return 'groc';   // 정산·환불 줄은 메모로 어디서 산 건지 봐요
    return 'eat';
  }
  if (r.c === '친구모임' || r.c === '경조사·선물') return 'people';
  if (r.c === '생활·쇼핑') return 'shop';
  if (r.c === '교통') return 'move';
  return 'etc';
}
const isLiving = r => r.g === '지출' && !isFixedRow(r);
const sumA = rows => rows.reduce((s, r) => s + r.a, 0);

async function loadAnalysis(force) {
  const A = S.ana || (S.ana = { month: today().slice(0, 7), open: {} });
  if (!force && A.rows && A.loaded === A.month && Date.now() - (A.at || 0) < 60000) return;
  const m = A.month;
  S.busy.ana = true;
  if (S.tab === 'ana') render();
  const cur = await api('app_ledger', { month: m });
  const prev = await api('app_ledger', { month: monthAdd(m, -1) });     // 방금 읽은 걸 다시 써서 빨라요
  if (A.month !== m) return;
  A.rows = cur.ledger.rows; A.prev = prev.ledger.rows; A.loaded = m; A.at = Date.now();
}
function anaMonth(k) {
  const A = S.ana;
  A.month = monthAdd(A.month, k);
  A.rows = null; A.open = {};
  render();
  autoLoad('ana', true);
}

function viewAnalysis() {
  const A = S.ana || (S.ana = { month: today().slice(0, 7), open: {} });
  const [y, m] = A.month.split('-').map(Number);
  const head = h('div', { class: 'month-nav' },
    h('h1', { class: 'large' }, m + '월 생활비', h('span', { class: 'caption', style: { fontSize: '17px', marginLeft: '6px', fontWeight: 500 } }, y + '년')),
    h('div', { class: 'arrows' },
      h('button', { 'aria-label': '이전 달', onclick: () => anaMonth(-1) }, '‹'),
      h('button', { 'aria-label': '다음 달', onclick: () => anaMonth(1), disabled: A.month >= today().slice(0, 7) ? true : null }, '›')));
  if (!A.rows) return h('div', null, head, errBox(), h('div', { class: 'loading' }, h('span', { class: 'spin' }), '불러오는 중'));

  const live = A.rows.filter(isLiving), prevLive = (A.prev || []).filter(isLiving);
  const tot = sumA(live), ptot = sumA(prevLive);
  const fixedTot = sumA(A.rows.filter(r => r.g === '지출' && isFixedRow(r)));
  const unclassified = A.rows.filter(r => !r.c && r.a > 0);
  const G = {}, P = {};
  ANA_GROUPS.forEach(g => { G[g.k] = []; P[g.k] = 0; });
  live.forEach(r => G[anaGroup(r)].push(r));
  prevLive.forEach(r => { P[anaGroup(r)] += r.a; });
  const groups = ANA_GROUPS.map(g => Object.assign({ sum: sumA(G[g.k]), rows: G[g.k], prev: P[g.k] }, g))
    .filter(g => g.sum !== 0 || g.prev !== 0).sort((a, b) => b.sum - a.sum);

  const isCur = A.month === today().slice(0, 7);
  const dim = new Date(y, m, 0).getDate();
  const elapsed = isCur ? parseYmd(today()).getDate() : dim;
  const perDay = elapsed ? Math.round(tot / elapsed) : 0;
  const budget = Number(S.boot && S.boot.budget && S.boot.budget.amount) || 0;
  const diff = tot - ptot;

  const out = [head, errBox()];
  if (S.busy.ana) out.push(h('div', { class: 'stale' }, h('span', { class: 'spin' }), '새로 불러오는 중'));

  // 요약
  const over = budget && tot > budget;
  out.push(h('div', { class: 'card pad kpi ana-sum' },
    h('div', { class: 'lbl' }, '생활비 · 고정비 빼고'),
    h('div', { class: 'big' + (over ? ' neg' : '') }, won(tot)),
    budget ? h('div', null,
      h('div', { class: 'progress b' }, h('div', { class: 'u' + (over ? ' over' : tot / budget >= 0.9 ? ' warn' : ''), style: { width: Math.min(100, tot / budget * 100) + '%' } })),
      h('div', { class: 'caption', style: { marginTop: '6px' } }, '예산 ' + won(budget) + ' · ', h('b', { class: over ? 'neg' : '' }, over ? won(tot - budget) + ' 초과' : won(budget - tot) + ' 남음'))) : null,
    h('div', { class: 'grid' },
      h('div', null, h('div', { class: 'lbl' }, '하루 평균'), h('div', { class: 'v' }, won(perDay))),
      h('div', null, h('div', { class: 'lbl' }, '지난달 생활비'), h('div', { class: 'v' }, won(ptot)),
        ptot ? h('div', { class: 'caption ' + (diff > 0 ? 'neg' : 'pos') }, (diff > 0 ? '▲ ' : diff < 0 ? '▼ ' : '') + won(Math.abs(diff))) : null),
      h('div', null, h('div', { class: 'lbl' }, '고정비 (따로)'), h('div', { class: 'v' }, won(fixedTot))))));

  if (!live.length) {
    out.push(h('div', { class: 'loading' }, '이 달에는 생활비 내역이 아직 없어요'));
    return h('div', null, out);
  }

  // 구성 막대
  const pos = groups.filter(g => g.sum > 0);
  const posTot = pos.reduce((s, g) => s + g.sum, 0) || 1;
  out.push(h('div', { class: 'section-title' }, '어디에 썼나'));
  out.push(h('div', { class: 'card pad' },
    h('div', { class: 'stack', role: 'img', 'aria-label': pos.map(g => g.name + ' ' + won(g.sum)).join(', ') },
      pos.map(g => h('div', { style: { width: (g.sum / posTot * 100) + '%', background: g.color }, title: g.name }))),
    h('div', { class: 'stack-legend' }, pos.map(g => h('span', null, h('i', { style: { background: g.color } }), g.name, ' ', h('b', { class: 'num' }, pct(g.sum / posTot, 0)))))));

  // 덩어리별
  const max = Math.max(...groups.map(g => Math.abs(g.sum)), 1);
  out.push(h('div', { class: 'list bars ana' }, groups.map(g => {
    const open = !!A.open[g.k];
    const d = g.sum - g.prev;
    const items = g.rows.slice().sort((a, b) => b.a - a.a);
    const shown = items.slice(0, 12), rest = items.slice(12);
    return h('div', { class: 'grp' },
      h('button', { class: 'row', 'aria-expanded': open ? 'true' : 'false', onclick: () => { A.open[g.k] = !open; render(); } },
        h('div', { class: 'line' },
          h('span', null, g.icon + ' ' + g.name, h('span', { class: 'caption', style: { marginLeft: '6px', fontWeight: 400 } }, items.length + '건')),
          h('span', { class: 'amt' }, won(g.sum), h('span', { class: 'caption', style: { fontWeight: 400, marginLeft: '6px' } }, tot ? pct(g.sum / tot, 0) : ''))),
        h('div', { class: 'track' }, h('div', { class: 'fillbar', style: { width: Math.max(0, g.sum / max * 100) + '%', background: g.color } })),
        h('div', { class: 'diff' }, '지난달 ' + won(g.prev) + (d ? ' · ' + (d > 0 ? '▲ ' : '▼ ') + won(Math.abs(d)) : ''), h('span', { class: 'chev' + (open ? ' open' : '') }, '›'))),
      open ? h('div', { class: 'items' },
        shown.map(r => h('button', { class: 'it', onclick: () => editTx(r) },
          h('span', { class: 'd' }, Number(r.d.slice(5, 7)) + '/' + Number(r.d.slice(8))),
          h('span', { class: 'n' }, r.n || r.c),
          h('span', { class: 'a num' + (r.a < 0 ? ' pos' : '') }, won(r.a)))),
        rest.length ? h('div', { class: 'it more' }, '외 ' + rest.length + '건 · ' + won(sumA(rest))) : null) : null);
  })));

  // 큰 지출
  const top = live.slice().sort((a, b) => b.a - a.a).slice(0, 5).filter(r => r.a > 0);
  if (top.length) {
    out.push(h('div', { class: 'section-title' }, '큰 지출 TOP ' + top.length));
    out.push(h('div', { class: 'list' }, top.map(r => txRow(r))));
  }

  out.push(h('div', { class: 'help' },
    unclassified.length ? h('div', { class: 'warnline' }, '미분류 ' + unclassified.length + '건(' + won(sumA(unclassified)) + ')은 빠져 있어요. 가계부 탭에서 분류해 주세요.') : null,
    '식비는 가게 이름으로 나눴어요. 쿠팡·마트·코스트코는 장보기, 커피·편의점은 카페·편의점, 나머지는 외식·배달이에요. 친구모임과 경조사·선물은 사람 만나는 돈으로 묶었어요.'));
  return h('div', null, out);
}
