'use strict';
// Captures d'écran du guide illustré (livre à feuilleter), prises sur l'entreprise de DÉMONSTRATION
// (données fictives uniquement). À relancer après une évolution de l'interface :
//   ZOTRH_DB=/tmp/demo/db.sqlite ZOTRH_VAULT=/tmp/demo/vault node scripts/demo.js
//   ZOTRH_DB=/tmp/demo/db.sqlite ZOTRH_VAULT=/tmp/demo/vault node scripts/guide-captures.js
// Les images sont écrites dans public/guide/ (JPEG compressés).
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { chromium } = require('playwright');

const OUT = path.join(__dirname, '..', 'public', 'guide');
const ACCOUNTS = { admin: 'admin@demo.re', salarie: 'lea@demo.re', gerant: 'gerant@demo.re' };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = createApp(openDb()).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  let n = 0;
  for (const [role, email] of Object.entries(ACCOUNTS)) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    const login = await p.request.post(base + '/api/login', { data: { email, password: 'demo-zotrh-2026' } });
    if (!login.ok()) { console.log(`${email} : connexion impossible (lancez d'abord scripts/demo.js)`); await ctx.close(); continue; }
    await p.addInitScript((view) => { try { localStorage.setItem('zotrh-view', view); } catch { /* */ } }, role === 'salarie' ? 'perso' : 'admin');
    await p.goto(base + '/'); await p.waitForTimeout(1200);
    const ok = p.getByText("J'ai compris, je reçois"); if (await ok.count()) { await ok.first().click(); await p.waitForTimeout(300); }
    await p.addStyleTag({ content: '#toast{display:none!important}' });
    const routes = await p.evaluate((r) => [...new Set([...GUIDE[r].steps.map(([, h]) => h), ...GUIDE[r].cat.flatMap(([, items]) => items.map(([h]) => h))])], role);
    for (const h of new Set(['#/accueil', ...routes])) {
      await p.goto(base + '/' + h); await p.waitForTimeout(1300);
      await p.addStyleTag({ content: '#toast{display:none!important}' });
      // Les blocs « Mode d'emploi » sont repliés pour montrer l'écran lui-même
      await p.evaluate(() => document.querySelectorAll('details[open]').forEach((d) => { d.open = false; }));
      const file = path.join(OUT, `${role}-${h.slice(2)}.jpg`);
      await p.screenshot({ path: file, type: 'jpeg', quality: 62 });
      n++;
    }
    await ctx.close();
  }
  await browser.close(); server.close();
  console.log(`${n} captures dans public/guide/`);
})();
