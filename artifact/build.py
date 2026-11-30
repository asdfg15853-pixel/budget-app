#!/usr/bin/env python3
"""backend.js + ana.js + ui.js + app.css → 아티팩트 한 장 (dist/my-assets.html)"""
import pathlib
d = pathlib.Path(__file__).parent
css = (d / 'app.css').read_text(encoding='utf-8')
js = '\n'.join((d / f).read_text(encoding='utf-8') for f in ['backend.js', 'ledgerdb.js', 'ana.js', 'ui.js'])
icon = (d / 'icon192.b64').read_text().strip()
TAB = '<button data-tab="{k}" role="tab" aria-label="{l}"><svg viewBox="0 0 24 24" aria-hidden="true">{svg}</svg><span>{l}</span></button>'
tabs = ''.join(TAB.format(k=k, l=l, svg=svg) for k, l, svg in [
    ('add', '입력', '<circle cx="12" cy="12" r="9.2"/><path d="M12 7.5v9M7.5 12h9"/>'),
    ('ledger', '가계부', '<rect x="4" y="4.5" width="16" height="15.5" rx="3"/><path d="M4 9h16M8.5 2.8v3.4M15.5 2.8v3.4M8 13h3M8 16.5h6"/>'),
    ('ana', '분석', '<circle cx="12" cy="12" r="8.6"/><path d="M12 3.4V12l6.1 6.1"/><path d="M12 12h8.6"/>'),
    ('dash', '대시보드', '<path d="M4 19.5h16"/><path d="M6.5 16v-4M11 16V8M15.5 16v-6M20 16V5"/>'),
    ('assets', '자산', '<rect x="3.5" y="7" width="17" height="12.5" rx="3"/><path d="M8.5 7V5.5a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2V7M3.5 12.5h17"/>'),
    ('settings', '설정', '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/>'),
])
html = f'''<title>나의 자산</title>
<meta name="claude:viewport-fit-sides" content="cover">
<style>
{css}
</style>
<div id="app">
  <main id="view" aria-live="polite"></main>
  <nav id="tabs" class="hidden" role="tablist" aria-label="화면">{tabs}</nav>
</div>
<div id="sheet-root"></div>
<div id="toast" role="status" aria-live="polite"></div>
<script>
const ICON_SRC = 'data:image/png;base64,{icon}';
{js}
</script>
'''
out = d / 'dist' / 'my-assets.html'
out.write_text(html, encoding='utf-8')
print(out, len(html.encode('utf-8')), 'bytes')
