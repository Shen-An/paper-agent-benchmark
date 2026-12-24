// Real browser E2E for 008 (R16) via Chromium headless + Chrome DevTools Protocol.
// Run in WSL with Node 24:
//   DSH_WEB_URL="http://127.0.0.1:18091/?token=..." node deploy/scripts/verify-benchmark-runs-browser.mjs
import fs from 'node:fs'
import net from 'node:net'
import { spawn } from 'node:child_process'
import WebSocket from '/home/shenan/.local/tools/dsh-0.2.2-rc.5/node_modules/ws/index.js'

const REPO = '/home/shenan/github/paper-agent-benchmark'
const SEED = JSON.parse(fs.readFileSync('/home/shenan/.cache/pa-008-e2e/seed.json', 'utf8'))
const DSH_WEB_URL = process.env.DSH_WEB_URL
if (!DSH_WEB_URL) throw new Error('DSH_WEB_URL (including ?token=) is required')
const CHROMIUM = process.env.CHROMIUM_BIN || '/snap/bin/chromium'
const PLATFORM = 'http://127.0.0.1:18080'
const STUB = 'http://127.0.0.1:18099'
const ADMIN_HEADERS = { 'X-Paper-Agent-User': 'admin', 'X-Paper-Agent-Role': 'ADMIN', 'Content-Type': 'application/json' }
const SHOT_DIR = process.env.BROWSER_SHOT_DIR || `${REPO}/specs/008-benchmark-run-execution/verification-assets/screenshots`
fs.mkdirSync(SHOT_DIR, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const summary = []
function pass(msg, detail = '') {
  const line = `PASS ${msg}${detail ? ' — ' + detail : ''}`
  console.log(line)
  summary.push({ status: 'PASS', message: line, at: new Date().toISOString() })
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => resolve(p))
    })
  })
}

async function platformApi(method, path, body) {
  const r = await fetch(`${PLATFORM}${path}`, {
    method,
    headers: ADMIN_HEADERS,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  if (r.status >= 400) throw new Error(`platform ${method} ${path} -> ${r.status}: ${text.slice(0, 400)}`)
  return data
}

async function stubBehavior(routes) {
  const r = await fetch(`${STUB}/__admin/behavior`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ routes, defaultReply: '正确结论：默认本地模型输出', defaultStatus: 200, defaultDelayMs: 0 }),
  })
  if (!r.ok) throw new Error(`stub behavior failed: ${r.status}`)
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl, { maxPayload: 64 * 1024 * 1024 })
    this.nextId = 1
    this.pending = new Map()
    this.consoleErrors = []
    this.exceptions = []
    this.ready = new Promise((resolve, reject) => {
      this.ws.once('open', resolve)
      this.ws.once('error', reject)
    })
    this.ws.on('message', (raw) => {
      let msg
      try { msg = JSON.parse(String(raw)) } catch { return }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) p.reject(new Error(`CDP ${msg.error.message}`))
        else p.resolve(msg.result)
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
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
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
      } catch (e) {
        lastInfo = String(e.message).slice(0, 200)
      }
      await sleep(2000)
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
  close() {
    try { this.ws.close() } catch { /* ignore */ }
  }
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
      if (!btns.length) {
        const visible = [...document.querySelectorAll('button')].filter(b => b.getBoundingClientRect().width > 0).map(b => (b.innerText || '').trim().slice(0, 40)).slice(0, 20);
        return { done: true, visible };
      }
      btns[btns.length - 1].click();
      return { done: false };
    })()`);
    if (info.done) {
      console.log('Visible buttons after onboarding dismissal:', JSON.stringify(info.visible));
      return;
    }
    await sleep(1200);
  }
}

async function openBenchRunsTab(client) {
  await client.evalJs(`(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    // Click close button on any visible dialog overlays left over
    for (const dlg of document.querySelectorAll('[role="dialog"]')) {
      const closeBtn = [...dlg.querySelectorAll('button')].find(b => /close|关闭|cancel/i.test(b.getAttribute('aria-label') || '') || (b.innerText || '').trim() === '取消');
      if (closeBtn && closeBtn.getBoundingClientRect().width > 0) closeBtn.click();
    }
  })()`);
  await sleep(500);
  const hasTabs = await client.evalJs(`document.querySelectorAll('[data-benchmark-tab]').length >= 6`);
  if (!hasTabs) {
    const clicked = await client.evalJs(`(() => {
      const btns = [...document.querySelectorAll('button')].filter(e => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && e.textContent && e.textContent.includes('Benchmark · 维护台');
      });
      if (!btns.length) return false;
      btns[0].click();
      return true;
    })()`);
    if (!clicked) throw new Error('Benchmark sidebar button not found among buttons');
  }
  await client.waitFor(`return document.querySelectorAll('[data-benchmark-tab]').length >= 6`, 20000, 'benchmark 6 tabs');
  await client.evalJs(`document.querySelector('[data-benchmark-tab="runs"]').click()`);
}

async function main() {
  const port = await freePort()
  const chrome = spawn(CHROMIUM, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run',
    '--no-default-browser-check', '--window-size=1440,1000', `--remote-debugging-port=${port}`,
    '--user-data-dir=/home/shenan/.cache/pa-chromium-008-e2e', 'about:blank',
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

    // Pre-configure stub routes for UC-02 prompts and later slow cancel prompt
    await stubBehavior([
      { matchPromptContains: 'E2EMK_PASS', reply: '正确结论：模型给出的准确要点', status: 200 },
      { matchPromptContains: 'E2EMK_FAIL', reply: '偏离主题的回答，没有关键词', status: 200 },
      { matchPromptContains: 'E2EMK_PEND', reply: '正确结论：观点性回答，建议复核语义', status: 200 },
      { matchPromptContains: 'E2ESLOW', reply: '正确结论：慢速完成', delayMs: 12000, status: 200 },
    ])

    await client.send('Page.navigate', { url: DSH_WEB_URL })
    await sleep(3000)
    await dismissOnboarding(client)
    await client.shot('00-workbench-initial.png')
    await openBenchRunsTab(client)
    await client.waitFor(`return document.querySelectorAll('[data-run-open]').length > 0`, 20000, 'runs rows loaded from platform')
    const hasPrevVerified = await client.evalJs(`!!document.querySelector('[title="${SEED.verifiedRunId}"]')`)
    if (!hasPrevVerified) throw new Error(`runs list did not show previously verified run ${SEED.verifiedRunId}`)
    pass('Browser: maintenance console loads real runs from /benchmark-runs (no demo runs)', `verified ${SEED.verifiedRunId} visible`)
    await client.shot('01-runs-list-real-data.png')

    // Open NewRunModal
    await client.evalJs(`document.querySelector('[data-action="runs-new-run"]').click()`)
    await client.waitFor(`return !!(document.querySelector('#pa-nr-model') && document.querySelector('#pa-nr-suite') && document.querySelector('#pa-nr-rel'))`, 10000, 'new run modal selects')

    // Verify dropdown filters against platform API
    const modelPage = await platformApi('GET', '/api/v1/admin/model-deployments?limit=200')
    const allowedModels = new Set((modelPage.items || []).filter((m) => m.enabled !== false && m.modelMode === 'LOCAL_ENDPOINT').map((m) => m.modelDeploymentId || m.id))
    const modelOpts = await client.evalJs(`[...document.querySelector('#pa-nr-model').options].map(o => o.value)`)
    if (!modelOpts.every((v) => allowedModels.has(v))) throw new Error(`dropdown exposed non-LOCAL_ENDPOINT/disabled models: ${modelOpts}`)
    if (modelOpts.some((v) => v.includes('md-demo'))) throw new Error('dropdown exposed md-demo fake model')

    // Select model, release, suite via native setter + change event
    const selected = await client.evalJs(`(() => {
      const setSel = (id, val) => {
        const el = document.getElementById(id);
        const opt = [...el.options].find(o => o.value === val);
        const finalVal = opt ? opt.value : el.options[0]?.value;
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, finalVal || '');
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return finalVal;
      };
      const m = setSel('pa-nr-model', ${JSON.stringify(SEED.modelDeploymentId)});
      const r = setSel('pa-nr-rel', ${JSON.stringify(SEED.releaseId)});
      return { m, r };
    })()`)
    await sleep(300)
    const suiteSelResult = await client.evalJs(`(() => {
      const el = document.getElementById('pa-nr-suite');
      const target = ${JSON.stringify(SEED.uc02SuiteId)};
      const opt = [...el.options].find(o => o.value === target);
      if (!opt) return { ok: false, opts: [...el.options].map(o => o.value) };
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, opt.value);
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, value: opt.value };
    })()`)
    if (!suiteSelResult.ok) throw new Error(`uc02 suite not selectable: ${JSON.stringify(suiteSelResult)}`)
    await sleep(300)
    const confirmDisabled = await client.evalJs(`document.querySelector('[data-action="confirm-new-run"]').disabled`)
    if (confirmDisabled) throw new Error('confirm-new-run button still disabled after selecting valid fields')
    pass('Browser: new-run modal exposes filtered LOCAL_ENDPOINT models and published suites', `model=${selected.m}, suite=${suiteSelResult.value}`)
    await client.shot('02-new-run-modal.png')

    // Submit run
    await client.evalJs(`document.querySelector('[data-action="confirm-new-run"]').click()`)
    const browserRunId = await client.waitFor(`{
      const m = document.body.innerText.match(/运行详情 · (RUN-[0-9a-zA-Z]+)/);
      return m ? m[1] : '';
    }`, 20000, 'run detail modal opened after submit')
    pass('Browser: submitting new run called real platform and opened its detail', `runId=${browserRunId}`)

    // Wait for REVIEW_REQUIRED with 1 review button
    await client.waitFor(`
      const btns = document.querySelectorAll('[data-review-pass]').length;
      return document.body.innerText.includes('REVIEW_REQUIRED') && btns === 1;
    `, 240000, 'run reaching REVIEW_REQUIRED with 1 PENDING_REVIEW row')
    const runDetail = await platformApi('GET', `/api/v1/admin/benchmark-runs/${browserRunId}`)
    if (runDetail.outcomeCounts.PASSED !== 2 || runDetail.outcomeCounts.FAILED !== 1 || runDetail.outcomeCounts.PENDING_REVIEW !== 1) {
      throw new Error(`unexpected outcomeCounts for browser run: ${JSON.stringify(runDetail.outcomeCounts)}`)
    }
    const passBtnsCount = await client.evalJs(`document.querySelectorAll('[data-review-pass]').length`)
    if (passBtnsCount !== 1) throw new Error(`expected exactly 1 review button (PENDING_REVIEW only), got ${passBtnsCount}`)
    pass('Browser: real sandboxes executed to REVIEW_REQUIRED, review button only on PENDING_REVIEW row',
      `counts=${JSON.stringify(runDetail.outcomeCounts)}, passRate=${runDetail.passRate}`)
    await client.shot('03-run-review-required.png')

    // View evidence original text
    await client.evalJs(`(() => {
      // Expand a non-PENDING row first (it has object evidence artifacts)
      const btns = [...document.querySelectorAll('[data-result-expand]')];
      const nonPend = btns.find(b => b.closest('tr')?.getAttribute('data-result-verdict') !== 'PENDING_REVIEW') || btns[0];
      if (nonPend) nonPend.click();
    })()`)
    await client.waitFor(`return !!document.querySelector('[data-open-evidence]')`, 10000, 'evidence button after expanding result row')
    await client.evalJs(`document.querySelector('[data-open-evidence]').click()`)
    await client.waitFor(`
      const el = document.querySelector('[data-testid="evidence-preview"]');
      if (!el) return false;
      const t = el.innerText || '';
      return t.trim().length > 5 && !t.includes('正在加载') && !t.includes('证据读取失败');
    `, 20000, 'evidence preview content loaded')
    pass('Browser: evidence preview fetches S3 object content successfully')
    await client.shot('04-evidence-preview.png')

    // Submit manual review via real DOM input + click
    const reviewedResultId = await client.evalJs(`(() => {
      const btn = document.querySelector('[data-review-pass]');
      const rid = btn.getAttribute('data-review-pass');
      const input = document.querySelector('[data-review-reason="' + rid + '"]');
      const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, '维护台浏览器端复核：已核对原文与证据');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return rid;
    })()`)
    await sleep(300)
    const inputValCheck = await client.evalJs(`document.querySelector('[data-review-reason="${reviewedResultId}"]').value`)
    console.log('Review reason input value before click:', JSON.stringify(inputValCheck))
    await client.evalJs(`document.querySelector('[data-review-pass="${reviewedResultId}"]').click()`)
    await client.waitFor(`
      const t = document.querySelector('[data-testid="benchmark-toast"]')?.innerText || '';
      return t.includes('复核已保存') || t.includes('请填写复核理由') || t.includes('已被复核');
    `, 45000, 'review-specific toast')
    const toastText = await client.evalJs(`document.querySelector('[data-testid="benchmark-toast"]')?.innerText || ''`)
    console.log('Review toast:', toastText)
    let afterReview = null
    for (let i = 0; i < 20; i++) {
      afterReview = await platformApi('GET', `/api/v1/admin/benchmark-runs/${browserRunId}`)
      if (afterReview.status === 'COMPLETED') break
      await sleep(1000)
    }
    const reviewedRow = afterReview.caseResults.find((r) => (r.resultId || r.id) === reviewedResultId)
    if (afterReview.status !== 'COMPLETED' || reviewedRow.verdict !== 'PASSED' || reviewedRow.autoVerdict !== 'PENDING_REVIEW') {
      throw new Error(`API state after browser review mismatch: status=${afterReview.status}, row=${JSON.stringify(reviewedRow)}`)
    }
    pass('Browser: manual review PUT persisted to platform, run completed and autoVerdict preserved', `runId=${browserRunId}`)
    await client.shot('05-run-completed-after-review.png')

    // Create slow run via API, then F5 refresh to verify recovery AND cancel/rerun from fresh state
    const slowRun = await platformApi('POST', '/api/v1/admin/benchmark-runs', {
      agentReleaseId: SEED.releaseId, modelDeploymentId: SEED.modelDeploymentId, benchmarkSuiteId: SEED.uc03SuiteId,
    })
    const slowRunId = slowRun.runId

    await client.send('Page.reload', { ignoreCache: true })
    await sleep(2500)
    await dismissOnboarding(client)
    await openBenchRunsTab(client)
    await client.waitFor(`
      const tr = document.querySelector('[title="${browserRunId}"]')?.closest('tr');
      return tr && tr.innerText.includes('COMPLETED');
    `, 20000, 'completed run restored after F5 refresh')
    pass('Browser: F5 page refresh restores runs from platform DB (completed run still COMPLETED)', `runId=${browserRunId}`)
    await client.shot('06-after-f5-refresh.png')

    // Cancel slowRunId via row button
    await client.waitFor(`return !!document.querySelector('[data-run-cancel="${slowRunId}"]')`, 20000, 'cancel button for slow run')
    await client.evalJs(`document.querySelector('[data-run-cancel="${slowRunId}"]').click()`)
    let cancelled = null
    for (let i = 0; i < 90; i++) {
      cancelled = await platformApi('GET', `/api/v1/admin/benchmark-runs/${slowRunId}`)
      if (cancelled.status === 'CANCELLED') break
      await sleep(2000)
    }
    if (!cancelled || cancelled.status !== 'CANCELLED') throw new Error(`slow run did not reach CANCELLED after UI cancel: ${cancelled?.status}`)
    pass('Browser: clicking 取消 on run list cancels run on platform', `runId=${slowRunId}, outcomeCounts=${JSON.stringify(cancelled.outcomeCounts)}`)

    // Rerun via row button (reload list so cancelled row shows rerun)
    await client.send('Page.reload', { ignoreCache: true })
    await sleep(2500)
    await dismissOnboarding(client)
    await openBenchRunsTab(client)
    await client.waitFor(`return !!document.querySelector('[data-run-rerun="${slowRunId}"]')`, 20000, 'rerun button on cancelled row')
    await client.evalJs(`document.querySelector('[data-run-rerun="${slowRunId}"]').click()`)
    const rerunIdText = await client.waitFor(`
      const m = document.body.innerText.match(/复跑自 (RUN-[0-9a-zA-Z]+)/);
      return m ? m[1] : '';
    `, 20000, 'rerun detail modal showing rerunOfRunId')
    if (rerunIdText !== slowRunId) throw new Error(`rerunOfRunId mismatch: ${rerunIdText} vs ${slowRunId}`)
    pass('Browser: clicking 复跑 creates new run linked to original via rerunOfRunId')
    await client.shot('07-rerun-from-browser.png')

    // Cancel the rerun run via API to leave no active queues running
    const detailNew = await client.evalJs(`(() => { const m = document.body.innerText.match(/运行详情 · (RUN-[0-9a-zA-Z]+)/); return m ? m[1] : ''; })()`)
    if (detailNew) await platformApi('POST', `/api/v1/admin/benchmark-runs/${detailNew}/cancel`, {})

    // Console error verification
    const relevantConsoleErrors = client.consoleErrors.filter((e) => !e.url.includes('favicon') && !e.text.includes('favicon'))
    const hardConsoleErrors = relevantConsoleErrors.filter((e) => !e.text.startsWith('Failed to load resource'))
    if (client.exceptions.length > 0 || hardConsoleErrors.length > 0) {
      throw new Error(`browser JS errors: exceptions=${JSON.stringify(client.exceptions)}, consoleErrors=${JSON.stringify(hardConsoleErrors)}`)
    }
    pass('Browser: zero runtime exceptions and zero plugin console errors during full E2E',
      `exceptions=${client.exceptions.length}, non-resource consoleErrors=${hardConsoleErrors.length}, resourceMessages=${relevantConsoleErrors.length}`)

    fs.writeFileSync('/home/shenan/.cache/pa-browser-e2e-008.json', JSON.stringify({ ok: true, browserRunId, summary }, null, 2))
    console.log(`BROWSER_E2E_ALL_PASSED browserRunId=${browserRunId}`)
  } finally {
    if (client) client.close()
    chrome.kill('SIGKILL')
  }
}

main().catch((e) => {
  console.error('BROWSER_E2E_FAILED:', e)
  process.exit(1)
})
