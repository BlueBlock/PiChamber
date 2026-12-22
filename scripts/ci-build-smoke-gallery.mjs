#!/usr/bin/env node
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const inDir = path.resolve(process.argv[2] || 'artifacts-in');
const outDir = path.resolve(process.argv[3] || 'gallery-out');

const escapeHtml = (value) => String(value ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

async function main() {
  await mkdir(outDir, { recursive: true });
  const entries = await readdir(inDir, { withFileTypes: true });
  const runs = [];

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const osKey = entry.name.replace(/^electron-ui-smoke-/, '');
    const srcOsDir = path.join(inDir, entry.name);
    const dstOsDir = path.join(outDir, osKey);
    await mkdir(dstOsDir, { recursive: true });

    let metrics = { osLabel: osKey, status: 'unknown', captures: [], pageErrors: [], consoleErrors: [] };
    try {
      const raw = await readFile(path.join(srcOsDir, 'metrics.json'), 'utf8');
      metrics = JSON.parse(raw);
    } catch {
      // keep default metrics
    }

    const files = await readdir(srcOsDir);
    for (const file of files) {
      if (file.endsWith('.png') || file.endsWith('.json') || file.endsWith('.log')) {
        await copyFile(path.join(srcOsDir, file), path.join(dstOsDir, file));
      }
    }

    runs.push({ osKey, metrics });
  }

  const allItems = [];
  for (const { osKey, metrics } of runs) {
    for (const cap of metrics.captures || []) {
      allItems.push({
        osKey,
        osLabel: metrics.osLabel || osKey,
        file: cap.file,
        src: `${osKey}/${cap.file}`,
        title: cap.title || cap.file,
        theme: cap.theme || 'light',
        elapsedMs: cap.elapsedMs ?? 0,
      });
    }
  }

  const summaryCards = runs.map(({ osKey, metrics }) => {
    const ok = metrics.status === 'passed';
    const badge = ok ? '<span class="badge pass">PASSED</span>' : '<span class="badge fail">FAILED</span>';
    const errCount = (metrics.pageErrors?.length || 0);
    const consoleErrCount = (metrics.consoleErrors?.length || 0);
    return `
      <div class="metric-card">
        <div class="metric-head">
          <strong>${escapeHtml(metrics.osLabel || osKey)}</strong>
          ${badge}
        </div>
        <div class="metric-grid">
          <div><span>Platform</span><b>${escapeHtml(metrics.platform || 'n/a')} / ${escapeHtml(metrics.arch || 'n/a')}</b></div>
          <div><span>Electron</span><b>${escapeHtml(metrics.electronVersion || 'n/a')}</b></div>
          <div><span>Captures</span><b>${metrics.captures?.length || 0}</b></div>
          <div><span>Duration</span><b>${((metrics.durationMs || 0) / 1000).toFixed(1)}s</b></div>
          <div><span>Page errors</span><b>${errCount}</b></div>
          <div><span>Console errors</span><b>${consoleErrCount}</b></div>
        </div>
        ${metrics.error ? `<div class="error-box">${escapeHtml(metrics.error)}</div>` : ''}
      </div>`;
  }).join('\n');

  const filterButtons = [
    `<button class="filter-btn active" data-filter="all">All (${allItems.length})</button>`,
    ...runs.map(({ osKey, metrics }) => {
      const count = (metrics.captures || []).length;
      return `<button class="filter-btn" data-filter="${escapeHtml(osKey)}">${escapeHtml(metrics.osLabel || osKey)} (${count})</button>`;
    }),
  ].join('\n');

  const cardsHtml = allItems.map((item, index) => `
    <article class="shot-card" data-os="${escapeHtml(item.osKey)}" data-index="${index}">
      <div class="shot-thumb" onclick="openLightbox(${index})">
        <img src="${escapeHtml(item.src)}" alt="${escapeHtml(`${item.osLabel} — ${item.title}`)}" loading="lazy">
      </div>
      <div class="shot-meta">
        <div>
          <div class="shot-title">${escapeHtml(item.title)}</div>
          <div class="shot-sub">${escapeHtml(item.osLabel)} · ${escapeHtml(item.theme)} · ${item.elapsedMs}ms</div>
        </div>
        <a class="raw-link" href="${escapeHtml(item.src)}" target="_blank" rel="noopener">PNG</a>
      </div>
    </article>`).join('\n');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PiChamber Multi-OS Electron UI Smoke Gallery</title>
<style>
  :root {
    --bg: #0f1115;
    --panel: #171a21;
    --border: #272c38;
    --text: #e6ebf5;
    --muted: #98a2b3;
    --accent: #4c8dff;
    --pass: #1f8f5f;
    --fail: #c93b45;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.45;
  }
  header {
    padding: 20px 28px;
    border-bottom: 1px solid var(--border);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  header h1 { margin: 0; font-size: 20px; }
  header p { margin: 4px 0 0; color: var(--muted); font-size: 13px; }
  main { padding: 24px 28px 48px; max-width: 1680px; margin: 0 auto; }
  .metrics {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
    gap: 16px;
    margin-bottom: 24px;
  }
  .metric-card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 16px;
  }
  .metric-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 12px;
  }
  .badge {
    font-size: 11px;
    font-weight: 700;
    padding: 3px 8px;
    border-radius: 999px;
    letter-spacing: 0.04em;
  }
  .badge.pass { background: rgba(31, 143, 95, 0.2); color: #6be2a8; border: 1px solid var(--pass); }
  .badge.fail { background: rgba(201, 59, 69, 0.2); color: #ff8c94; border: 1px solid var(--fail); }
  .metric-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
    font-size: 12px;
  }
  .metric-grid span { display: block; color: var(--muted); font-size: 11px; }
  .error-box {
    margin-top: 12px;
    padding: 10px;
    border-radius: 6px;
    background: rgba(201, 59, 69, 0.14);
    border: 1px solid var(--fail);
    color: #ffb3b8;
    font-size: 12px;
    word-break: break-word;
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 18px;
  }
  .filter-btn {
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--border);
    padding: 7px 14px;
    border-radius: 8px;
    cursor: pointer;
    font-size: 13px;
  }
  .filter-btn.active {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
    font-weight: 600;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(460px, 1fr));
    gap: 18px;
  }
  .shot-card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    overflow: hidden;
  }
  .shot-card.hidden { display: none; }
  .shot-thumb {
    aspect-ratio: 16 / 10;
    background: #090b0f;
    cursor: zoom-in;
    overflow: hidden;
  }
  .shot-thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .shot-meta {
    padding: 12px 14px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
  }
  .shot-title { font-weight: 600; font-size: 14px; }
  .shot-sub { color: var(--muted); font-size: 12px; margin-top: 2px; }
  .raw-link {
    color: var(--accent);
    text-decoration: none;
    font-size: 12px;
    border: 1px solid var(--border);
    padding: 4px 8px;
    border-radius: 6px;
  }
  .lightbox {
    position: fixed;
    inset: 0;
    background: rgba(5, 7, 11, 0.92);
    display: none;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 20px;
    z-index: 999;
  }
  .lightbox.open { display: flex; }
  .lightbox img {
    max-width: 95vw;
    max-height: 84vh;
    border-radius: 8px;
    border: 1px solid var(--border);
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.6);
  }
  .lightbox-bar {
    margin-top: 12px;
    display: flex;
    align-items: center;
    gap: 14px;
    font-size: 13px;
    color: var(--text);
  }
  .lightbox-bar button {
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--border);
    padding: 6px 12px;
    border-radius: 6px;
    cursor: pointer;
  }
</style>
</head>
<body>
<header>
  <div>
    <h1>PiChamber Multi-OS Electron UI Smoke Gallery</h1>
    <p>Real Electron app captures from GitHub Actions runners (synthetic seeded demo data, zero CDNs).</p>
  </div>
</header>
<main>
  <section class="metrics">
    ${summaryCards}
  </section>
  <div class="toolbar">
    ${filterButtons}
  </div>
  <section class="grid" id="grid">
    ${cardsHtml}
  </section>
</main>
<div class="lightbox" id="lightbox" onclick="if(event.target===this)closeLightbox()">
  <img id="lb-img" src="" alt="">
  <div class="lightbox-bar">
    <button onclick="stepLightbox(-1)">Prev</button>
    <span id="lb-caption"></span>
    <button onclick="stepLightbox(1)">Next</button>
    <button onclick="closeLightbox()">Close (Esc)</button>
  </div>
</div>
<script>
  const ITEMS = ${JSON.stringify(allItems)};
  let currentIndex = 0;

  document.querySelectorAll('.filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const filter = btn.dataset.filter;
      document.querySelectorAll('.shot-card').forEach((card) => {
        card.classList.toggle('hidden', filter !== 'all' && card.dataset.os !== filter);
      });
    });
  });

  function renderLightbox() {
    const item = ITEMS[currentIndex];
    if (!item) return;
    document.getElementById('lb-img').src = item.src;
    document.getElementById('lb-caption').textContent = item.osLabel + ' — ' + item.title + ' (' + item.theme + ')';
  }
  function openLightbox(index) {
    currentIndex = index;
    renderLightbox();
    document.getElementById('lightbox').classList.add('open');
  }
  function closeLightbox() {
    document.getElementById('lightbox').classList.remove('open');
  }
  function stepLightbox(delta) {
    if (!ITEMS.length) return;
    currentIndex = (currentIndex + delta + ITEMS.length) % ITEMS.length;
    renderLightbox();
  }
  document.addEventListener('keydown', (e) => {
    const lb = document.getElementById('lightbox');
    if (!lb.classList.contains('open')) return;
    if (e.key === 'Escape') closeLightbox();
    if (e.key === 'ArrowRight') stepLightbox(1);
    if (e.key === 'ArrowLeft') stepLightbox(-1);
  });
</script>
</body>
</html>
`;

  await writeFile(path.join(outDir, 'index.html'), html, 'utf8');
  console.log(`[ci-build-smoke-gallery] Wrote ${path.join(outDir, 'index.html')} with ${allItems.length} screenshots across ${runs.length} OS runs.`);
}

await main();
