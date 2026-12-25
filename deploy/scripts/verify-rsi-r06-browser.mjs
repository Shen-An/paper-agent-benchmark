// Real browser E2E for R06 (011) via Chromium headless + Chrome DevTools Protocol.
// Verifies the "反馈与 RSI" read-only view against persisted real experiments
// (UC-03 R1 accepted / R2 regression rejected, UC-06-D H_T=H_0, UC-04-B incomplete test).
// Run in WSL with Node 24:
//   DSH_WEB_URL="http://127.0.0.1:18091/?token=..." node deploy/scripts/verify-rsi-r06-browser.mjs
import fs from 'node:fs'
import net from 'node:net'
import { spawn } from 'node:child_process'
import WebSocket from '/home/shenan/.local/tools/dsh-0.2.2-rc.5/node_modules/ws/index.js'

const REPO = '/home/shenan/github/paper-agent-benchmark'
const REPORT = JSON.parse(fs.readFileSync(process.env.R06_REPORT || '/tmp/r06-verification-report.json', 'utf8'))
const UC03 = process.env.R06_UC03 || REPORT.artifacts.uc03ExperimentId
const UCD = process.env.R06_UCD || REPORT.artifacts.ucdExperimentId
const UCB = process.env.R06_UCB || REPORT.artifacts.ucbExperimentId
if (!UC03 || !UCD || !UCB) throw new Error('R06 report must contain uc03/ucd/ucb experiment IDs')
const DSH_WEB_URL = process.env.DSH_WEB_URL
if (!DSH_WEB_URL) throw new Error('DSH_WEB_URL (including ?token=) is required')
const CHROMIUM = process.env.CHROMIUM_BIN || '/snap/bin/chromium'
const PLATFORM = 'http://127.0.0.1:18080'
const ADMIN_HEADERS = { 'X-Paper-Agent-User': 'admin', 'X-Paper-Agent-Role': 'ADMIN', 'Content-Type': 'application/json' }
const SHOT_DIR = process.env.BROWSER_SHOT_DIR || `${REPO}/specs/011-rsi-multiround-independent-test/verification-assets/screenshots`
fs.mkdirSync(SHOT_DIR, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const summary = []
const failures = []
function pass(msg, detail = '') {
  const line = `PASS ${msg}${detail ? ' — ' + detail : ''}`
  console.log(line)
  summary.push({ status: 'PASS', message: line, at: new Date().toISOString() })
}
function fail(msg, detail = '') {
  const line = `FAIL ${msg}${detail ? ' — ' + detail : ''}`
  console.log(line)
  summary.push({ status: 'FAIL', message: line, at: new Date().toISOString() })
  failures.push(line)
}
function check(cond, msg, detail = '') {
  if (cond) pass(msg, detail); else fail(msg, detail)
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
  })
}

async function platformApi(method, path, body) {
  const r = await fetch(`${PLATFORM}${path}`, { method, headers: ADMIN_HEADERS, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  if (r.status >= 400) throw new Error(`platform ${method} ${path} -> ${r.status}: ${text.slice(0, 400)}`)
  return data
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl, { maxPayload: 64 * 1024 * 1024 })
    this.nextId = 1
    this.pending = new Map()
    this.consoleErrors = []
    this.exceptions = []
    this.ready = new Promise((resolve, reject) => { this.ws.once('open', resolve); this.ws.once('error', reject) })
    this.ws.on('message', (raw) => {
      let msg
      try { msg = JSON.parse(String(raw)) } catch { return }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) p.reject(new Error(`CDP ${msg.error.message}`)); else p.resolve(msg.result)
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
        const url = msg.params.stackTrace?.callFrames?.[0]?.url || ''
        this.consoleErrors.push({ text, url })
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails
        this.exceptions.push(d.exception?.description || d.text || JSON.stringify(d))
      }
    })
  }
  async send(method, params = {}) {
    await this.ready
    const id = this.nextId++
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })) })
  }
  async evalJs(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error('Page eval exception: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text))
    return r.result?.value
  }
  async waitFor(fnJs, timeoutMs, label) {
    const deadline = Date.now() + timeoutMs
    let lastInfo = ''
    while (Date.now() < deadline) {
      try {
        const val = await this.evalJs(`(() => { const __r = (() => { ${fnJs} })(); return (__r !== null && typeof __r === 'object') ? true : __r; })()`)
        if (val) return val
        lastInfo = await this.evalJs('document.body ? document.body.innerText.slice(-500) : "no body"').catch(() => '')
      } catch (e) { lastInfo = String(e.message).slice(0, 200) }
      await sleep(1500)
    }
    throw new Error(`Timed out waiting for ${label} (${timeoutMs}ms). Last page text: ${lastInfo}`)
  }
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' })
    const file = `${SHOT_DIR}/${name}`
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'))
    console.log(`SCREENSHOT ${file} (${fs.statSync(file).size} bytes)`)
    return file
  }
  close() { try { this.ws.close() } catch { /* ignore */ } }
}

async function dismissOnboarding(client) {
  for (let step = 0; step < 6; step++) {
    const info = await client.evalJs(`(() => {
      const labels = ['Continue', '继续'];
      const btns = [...document.querySelectorAll('button, [role="button"]')].filter(b => {
        const r = b.getBoundingClientRect();
        const st = window.getComputedStyle(b);
        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && labels.some(l => (b.innerText || '').trim() === l);
      });
      if (!btns.length) return { done: true };
      btns[btns.length - 1].click();
      return { done: false };
    })()`)
    if (info.done) return
    await sleep(1200)
  }
}

async function openRsiTab(client) {
  await client.evalJs(`(() => {
    for (const dlg of document.querySelectorAll('[role="dialog"]')) {
      const closeBtn = [...dlg.querySelectorAll('button')].find(b => /close|关闭|cancel/i.test(b.getAttribute('aria-label') || '') || (b.innerText || '').trim() === '取消');
      if (closeBtn && closeBtn.getBoundingClientRect().width > 0) closeBtn.click();
    }
  })()`)
  await sleep(500)
  const hasTabs = await client.evalJs(`document.querySelectorAll('[data-benchmark-tab]').length >= 6`)
  if (!hasTabs) {
    const clicked = await client.evalJs(`(() => {
      const btns = [...document.querySelectorAll('button')].filter(e => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && e.textContent && e.textContent.includes('Benchmark · 维护台');
      });
      if (!btns.length) return false;
      btns[0].click();
      return true;
    })()`)
    if (!clicked) throw new Error('Benchmark sidebar button not found among buttons')
  }
  await client.waitFor(`return document.querySelectorAll('[data-benchmark-tab]').length >= 6`, 20000, 'benchmark 6 tabs')
  await client.evalJs(`document.querySelector('[data-benchmark-tab="rsi"]').click()`)
  await client.waitFor(`return !!document.querySelector('[data-rsi-detail="${UC03}"]')`, 30000, 'RSI experiment rows loaded from platform')
}

async function openDetail(client, expId) {
  await client.evalJs(`(() => {
    const btn = document.querySelector('[data-rsi-detail="${expId}"]');
    if (btn) btn.click();
  })()`)
  await client.waitFor(`
    const body = document.querySelector('[data-testid="rsi-detail-body"]');
    return !!body && body.innerText.includes('${expId}');
  `, 20000, `RSI detail modal for ${expId}`)
  await sleep(600)
  return client.evalJs(`(() => {
    const dlg = document.querySelector('[role="dialog"]');
    return { text: dlg ? dlg.innerText : '', buttons: dlg ? [...dlg.querySelectorAll('button')].map(b => (b.innerText || '').trim()).filter(Boolean) : [] };
  })()`)
}

async function closeDetail(client) {
  await client.evalJs(`(() => {
    const dlg = document.querySelector('[role="dialog"]');
    if (!dlg) return;
    const closeBtn = [...dlg.querySelectorAll('button')].find(b => /close|关闭/i.test(b.getAttribute('aria-label') || '') || (b.innerText || '').trim() === '关闭');
    if (closeBtn) closeBtn.click();
  })()`)
  await sleep(500)
}

// Minimum contrast ratio across visible text inside the dialog (WCAG relative luminance).
const CONTRAST_FN = `(() => {
  function lum(rgb) {
    const c = rgb.map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function parse(str) {
    const m = String(str).match(/rgba?\\(([^)]+)\\)/);
    if (!m) return null;
    const p = m[1].split(',').map(x => parseFloat(x));
    return { rgb: p.slice(0, 3), a: p.length > 3 ? p[3] : 1 };
  }
  function bgOf(el) {
    let cur = el;
    while (cur) {
      const st = getComputedStyle(cur);
      const p = parse(st.backgroundColor);
      if (p && p.a > 0.5) return p.rgb;
      cur = cur.parentElement;
    }
    return [255, 255, 255];
  }
  const dlg = document.querySelector('[role="dialog"]');
  if (!dlg) return { min: null, reason: 'no dialog' };
  let min = 21; let worst = '';
  for (const el of dlg.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length > 0);
    if (!own) continue;
    const st = getComputedStyle(el);
    const fg = parse(st.color); if (!fg) continue;
    const bg = bgOf(el);
    const l1 = lum(fg.rgb), l2 = lum(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    if (ratio < min) { min = ratio; worst = (el.innerText || '').trim().slice(0, 40); }
  }
  return { min, worst, theme: document.documentElement.dataset.dsThemeSource || null };
})()`

async function setColorScheme(client, scheme) {
  await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
  await sleep(1200)
}

async function main() {
  const api03 = await platformApi('GET', `/api/v1/admin/rsi-experiments/${UC03}`)
  const apiD = await platformApi('GET', `/api/v1/admin/rsi-experiments/${UCD}`)
  const apiB = await platformApi('GET', `/api/v1/admin/rsi-experiments/${UCB}`)

  const port = await freePort()
  const chrome = spawn(CHROMIUM, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run',
    '--no-default-browser-check', '--window-size=1440,1200', `--remote-debugging-port=${port}`,
    '--user-data-dir=/home/shenan/.cache/pa-chromium-r06-e2e', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] })

  let client = null
  try {
    let targets = []
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/json/list`)
        targets = await r.json()
        if (targets.some((t) => t.type === 'page')) break
      } catch { /* retry */ }
      await sleep(500)
    }
    const pageTarget = targets.find((t) => t.type === 'page')
    if (!pageTarget) throw new Error('Chromium CDP page target never appeared')
    client = new CdpClient(pageTarget.webSocketDebuggerUrl)
    await client.send('Page.enable')
    await client.send('Runtime.enable')

    await setColorScheme(client, 'light')
    await client.send('Page.navigate', { url: DSH_WEB_URL })
    await sleep(3000)
    await dismissOnboarding(client)
    await openRsiTab(client)
    pass('Browser: 反馈与 RSI tab loads real experiments from platform', `rows include ${UC03}, ${UCD}, ${UCB}`)
    await client.shot('00-rsi-list-real-data.png')

    // ---- UC-03: R1 accepted, R2 regression rejected, independent test complete ----
    const d03 = await openDetail(client, UC03)
    const t03 = d03.text
    const rounds03 = api03.rounds || []
    const codes03 = rounds03.map((r) => r.selectorReasonCode)
    const it03 = api03.independentTest || {}
    check(codes03.join(',') === 'ACCEPTED,REGRESSION_ON_PASSED_CASES' && rounds03.length === 2,
      'Browser UC-03: two rounds rendered with ACCEPTED then REGRESSION_ON_PASSED_CASES',
      `api codes=${JSON.stringify(codes03)}`)
    check(t03.includes('迭代记录（rounds · 2）') && t03.includes('ACCEPTED') && t03.includes('REGRESSION_ON_PASSED_CASES')
      && t03.includes('paper-behavior.md') && t03.includes('晋级') && t03.includes('保留父版本'),
      'Browser UC-03: rounds table shows promotion, parent retained, reason codes and candidate diff path')
    const selectedRow = await client.evalJs(`(() => {
      const rows = [...document.querySelectorAll('[role="dialog"] .pa-kv-row')];
      const row = rows.find(r => (r.querySelector('.pa-kv-key')?.innerText || '').includes('selectedRoundNo'));
      return row ? (row.querySelector('.pa-kv-val')?.innerText || '').trim() : null;
    })()`)
    check(selectedRow === String(api03.selectedRoundNo) && selectedRow === '1',
      'Browser UC-03: selectedRoundNo shows 1', `rendered=${selectedRow} api=${api03.selectedRoundNo}`)
    check(t03.includes('候选待审批（未上线）(CANDIDATE_READY)'),
      'Browser UC-03: adoptionStatus labelled 候选待审批（未上线）')
    const delta03 = `+${Number(it03.testDelta).toFixed(2)} pt`
    check(t03.includes(delta03), `Browser UC-03: testDelta shows ${delta03} matching API`, `api=${it03.testDelta}`)
    const h0Rate = it03.h0?.passRate, htRate = it03.ht?.passRate
    check(h0Rate !== undefined && htRate !== undefined && t03.includes('H_0（初始基线）') && t03.includes('H_T（最终选中）'),
      'Browser UC-03: independent test section shows H_0 and H_T pass rates', `h0=${h0Rate} ht=${htRate}`)
    check(!d03.buttons.some((b) => /采用|回退|采纳/.test(b)),
      'Browser UC-03: no clickable 采用/回退 buttons in detail dialog', `buttons=${JSON.stringify(d03.buttons)}`)
    await client.shot('01-uc03-detail-complete.png')

    // ---- UC-06-D: no promotion, H_T = H_0 ----
    await closeDetail(client)
    const dD = await openDetail(client, UCD)
    const tD = dD.text
    const itD = apiD.independentTest || {}
    check(tD.includes('迭代记录（rounds · 2）') && tD.includes('NO_EFFECTIVE_CHANGE') && tD.includes('PASS_RATE_NOT_IMPROVED')
      && (apiD.selectedRoundNo === null || apiD.selectedRoundNo === undefined),
      'Browser UC-06-D: two non-promoted rounds and selectedRoundNo empty')
    check(tD.includes('H_T 等于初始基线 H_0') && tD.includes('0.00 pt') && itD.hTEqualsH0 === true && itD.testDelta === 0,
      'Browser UC-06-D: shows H_T 等于初始基线 H_0 and 0.00 pt', `hTEqualsH0=${itD.hTEqualsH0} testDelta=${itD.testDelta}`)
    await client.shot('02-uc06-d-h0-equals-ht.png')

    // ---- UC-04-B: incomplete independent test warning + null delta ----
    await closeDetail(client)
    const dB = await openDetail(client, UCB)
    const tB = dB.text
    check(tB.includes('独立测试验证未完成') && tB.includes('未完成') && !tB.includes('NaN'),
      'Browser UC-04-B: warning banner 独立测试验证未完成 and testDelta 未完成 (null not rendered as 0%)')
    check(tB.includes('采用状态（adoptionStatus）') && tB.includes('NONE'),
      'Browser UC-04-B: adoptionStatus NONE shown')
    await client.shot('03-uc04-b-incomplete-test.png')

    // ---- F5 refresh persistence ----
    await client.send('Page.reload', { ignoreCache: true })
    await sleep(3000)
    await dismissOnboarding(client)
    await openRsiTab(client)
    const d03b = await openDetail(client, UC03)
    check(d03b.text.includes('ACCEPTED') && d03b.text.includes('REGRESSION_ON_PASSED_CASES') && d03b.text.includes(delta03)
      && d03b.text.includes('已选轮次（selectedRoundNo）'),
      'Browser: F5 refresh keeps UC-03 detail identical (real persisted data)')
    await client.shot('04-uc03-after-f5-refresh.png')

    // ---- dark / light theme readability (host appearance follows prefers-color-scheme) ----
    await setColorScheme(client, 'dark')
    await client.send('Page.reload', { ignoreCache: true })
    await sleep(3000)
    await dismissOnboarding(client)
    await openRsiTab(client)
    await openDetail(client, UC03)
    const darkContrast = await client.evalJs(CONTRAST_FN)
    check(darkContrast && typeof darkContrast.min === 'number' && darkContrast.min >= 2,
      'Browser: dark theme RSI detail text contrast readable', `minContrast=${darkContrast?.min?.toFixed?.(2)} worst="${darkContrast?.worst}" theme=${darkContrast?.theme}`)
    await client.shot('05-uc03-detail-dark-theme.png')
    await closeDetail(client)
    await setColorScheme(client, 'light')
    await client.send('Page.reload', { ignoreCache: true })
    await sleep(3000)
    await dismissOnboarding(client)
    await openRsiTab(client)
    await openDetail(client, UC03)
    const lightContrast = await client.evalJs(CONTRAST_FN)
    check(lightContrast && typeof lightContrast.min === 'number' && lightContrast.min >= 2,
      'Browser: light theme RSI detail text contrast readable', `minContrast=${lightContrast?.min?.toFixed?.(2)} worst="${lightContrast?.worst}" theme=${lightContrast?.theme}`)
    await client.shot('06-uc03-detail-light-theme.png')

    // ---- console errors ----
    const relevant = client.consoleErrors.filter((e) => !e.url.includes('favicon') && !e.text.includes('favicon'))
    const hard = relevant.filter((e) => !e.text.startsWith('Failed to load resource'))
    check(client.exceptions.length === 0 && hard.length === 0,
      'Browser: zero runtime exceptions and zero console errors during R06 UI flow',
      `exceptions=${JSON.stringify(client.exceptions).slice(0, 300)}, hardConsoleErrors=${JSON.stringify(hard).slice(0, 300)}, resourceMessages=${relevant.length}`)

    const ok = failures.length === 0
    fs.writeFileSync('/home/shenan/.cache/pa-browser-e2e-r06.json', JSON.stringify({ ok, failures, summary, uc03: UC03, ucd: UCD, ucb: UCB }, null, 2))
    console.log(ok ? 'R06_BROWSER_E2E_ALL_PASSED' : `R06_BROWSER_E2E_FAILED (${failures.length})`)
    if (!ok) process.exitCode = 1
  } finally {
    if (client) client.close()
    chrome.kill('SIGKILL')
  }
}

main().catch((e) => {
  console.error('R06_BROWSER_E2E_FAILED:', e)
  process.exit(1)
})
