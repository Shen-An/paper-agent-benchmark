import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVER = path.join(__dirname, 'model-stub-server.mjs')
const NODE = process.execPath

let child = null
let baseUrl = ''

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port
      srv.close(() => resolve(port))
    })
  })
}

async function waitForReady(timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`model-stub exited early with ${child.exitCode}`)
    try {
      const res = await fetch(`${baseUrl}/v1/models`)
      if (res.ok) return
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 60))
  }
  throw new Error('model-stub did not become ready in time')
}

async function api(pathname, options = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  })
  const text = await res.text()
  let payload = null
  try { payload = JSON.parse(text) } catch { payload = text }
  return { status: res.status, headers: res.headers, payload, text }
}

function completion(body, headers = {}) {
  return api('/v1/chat/completions', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

before(async () => {
  const port = await freePort()
  baseUrl = `http://127.0.0.1:${port}`
  child = spawn(NODE, [SERVER], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stderr.on('data', () => {})
  await waitForReady()
})

after(async () => {
  if (!child || child.exitCode !== null) return
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGTERM')
  await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))])
  if (child.exitCode === null) child.kill('SIGKILL')
})

test('GET /v1/models returns frozen-model and reflects defaultModelId changes', async () => {
  const initial = await api('/v1/models')
  assert.equal(initial.status, 200)
  assert.equal(initial.payload.object, 'list')
  assert.equal(initial.payload.data[0].id, 'frozen-model')
  assert.equal(initial.payload.data[0].owned_by, 'local-stub')

  const updated = await api('/__admin/behavior', {
    method: 'POST',
    body: JSON.stringify({ defaultModelId: 'custom-frozen-model' }),
  })
  assert.equal(updated.status, 200)
  assert.equal(updated.payload.behavior.defaultModelId, 'custom-frozen-model')
  const afterUpdate = await api('/v1/models')
  assert.equal(afterUpdate.payload.data[0].id, 'custom-frozen-model')
  await api('/__admin/reset', { method: 'POST' })
})

test('routes match by matchPromptContains and concurrent requests never cross answers', async () => {
  const patch = await api('/__admin/behavior', {
    method: 'POST',
    body: JSON.stringify({
      routes: [
        { matchPromptContains: 'ALPHA-KEY', reply: '答案A-${lastUserPrompt}' },
        { matchPromptContains: 'BETA-KEY', reply: '答案B' },
        { matchPromptContains: 'ECHO-KEY', echoPrompt: true },
      ],
      defaultReply: '默认测试回答',
    }),
  })
  assert.equal(patch.status, 200)
  const results = await Promise.all([
    completion({ model: 'frozen-model', messages: [{ role: 'user', content: '请回答 ALPHA-KEY 问题' }] }),
    completion({ model: 'frozen-model', messages: [{ role: 'user', content: '请回答 BETA-KEY 问题' }] }),
    completion({ model: 'frozen-model', messages: [{ role: 'user', content: 'ECHO-KEY 原文回显' }] }),
    completion({ model: 'frozen-model', messages: [{ role: 'user', content: '无关问题' }] }),
  ])
  assert.equal(results[0].payload.choices[0].message.content, '答案A-请回答 ALPHA-KEY 问题')
  assert.equal(results[1].payload.choices[0].message.content, '答案B')
  assert.equal(results[2].payload.choices[0].message.content, 'ECHO-KEY 原文回显')
  assert.equal(results[3].payload.choices[0].message.content, '默认测试回答')
  assert.equal(results[0].payload.object, 'chat.completion')
  assert.ok(results[0].payload.id.startsWith('chatcmpl-'))
  assert.ok(results[0].payload.usage.total_tokens > 0)
})

test('delayMs takes effect and client disconnect does not crash stub', async () => {
  await api('/__admin/behavior', {
    method: 'POST',
    body: JSON.stringify({
      routes: [{ matchPromptContains: 'SLOW', reply: '慢速回答', delayMs: 300 }],
      defaultDelayMs: 0,
    }),
  })
  const started = Date.now()
  const res = await completion({ model: 'frozen-model', messages: [{ role: 'user', content: 'SLOW question' }] })
  const elapsed = Date.now() - started
  assert.equal(res.status, 200)
  assert.equal(res.payload.choices[0].message.content, '慢速回答')
  assert.ok(elapsed >= 280, `expected >=280ms, got ${elapsed}ms`)

  // Abort before delay finishes; stub must survive and answer subsequent requests.
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 30)
  await assert.rejects(() => fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    signal: controller.signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'frozen-model', messages: [{ role: 'user', content: 'SLOW abort' }] }),
  }))
  await new Promise((r) => setTimeout(r, 320))
  const alive = await api('/v1/models')
  assert.equal(alive.status, 200)
})

test('forced status 500 returns fakeAnswer sentinel for upstream rejection tests', async () => {
  await api('/__admin/behavior', {
    method: 'POST',
    body: JSON.stringify({
      routes: [{ matchPromptContains: 'BOOM', status: 500, reply: '不应返回' }],
    }),
  })
  const res = await completion({ model: 'frozen-model', messages: [{ role: 'user', content: 'BOOM now' }] })
  assert.equal(res.status, 500)
  assert.equal(res.payload.error.code, 'STUB_FORCED_ERROR')
  assert.match(res.payload.error.message, /stub forced error 500/)
  assert.equal(res.payload.fakeAnswer, '这段假文本绝不应被判成模型回答')
  assert.equal(res.payload.choices, undefined)
})

test('stream:true emits incremental SSE chunks and [DONE]', async () => {
  await api('/__admin/reset', { method: 'POST' })
  const longReply = '流式回答'.repeat(30)
  await api('/__admin/behavior', {
    method: 'POST',
    body: JSON.stringify({ routes: [{ matchPromptContains: 'STREAM', reply: longReply }] }),
  })
  const res = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'frozen-model',
      stream: true,
      stream_options: { include_usage: true },
      messages: [{ role: 'user', content: 'STREAM please' }],
    }),
  })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /text\/event-stream/)
  const text = await res.text()
  assert.ok(text.endsWith('data: [DONE]\n\n'))
  const dataLines = text.split('\n').filter((l) => l.startsWith('data: ') && !l.includes('[DONE]'))
  assert.ok(dataLines.length >= 4, 'expected role + content chunks + finish + usage')
  const chunks = dataLines.map((l) => JSON.parse(l.slice('data: '.length)))
  const assembled = chunks.flatMap((c) => c.choices || []).map((c) => c.delta?.content || '').join('')
  assert.equal(assembled, longReply)
  assert.equal(chunks.at(-2).choices[0].finish_reason, 'stop')
  assert.ok(chunks.at(-1).usage.total_tokens > 0)
})

test('__admin/requests records frozen upstream fields and /clear resets count', async () => {
  await api('/__admin/reset', { method: 'POST' })
  // Simulate relay overriding tampered client generation params with frozen values.
  const res = await completion(
    { model: 'frozen-model', temperature: 0, max_tokens: 4096, messages: [{ role: 'user', content: '冻结参数核对' }] },
    { authorization: 'Bearer any-relay-token' },
  )
  assert.equal(res.status, 200)
  const recorded = await api('/__admin/requests')
  assert.equal(recorded.status, 200)
  assert.equal(recorded.payload.count, 1)
  const item = recorded.payload.items[0]
  assert.equal(item.model, 'frozen-model')
  assert.equal(item.temperature, 0)
  assert.equal(item.max_tokens, 4096)
  assert.equal(item.stream, false)
  assert.equal(item.promptPreview, '冻结参数核对')
  assert.equal(item.matchedRoute, -1)
  assert.ok(!Number.isNaN(Date.parse(item.at)))

  const cleared = await api('/__admin/requests/clear', { method: 'POST' })
  assert.equal(cleared.status, 200)
  assert.equal(cleared.payload.count, 0)
  assert.equal((await api('/__admin/requests')).payload.count, 0)
})

test('POST /__admin/reset restores factory behavior and clears requests', async () => {
  await api('/__admin/behavior', {
    method: 'POST',
    body: JSON.stringify({ routes: [{ matchPromptContains: 'X', reply: 'Y', status: 503 }], defaultDelayMs: 99 }),
  })
  await completion({ model: 'frozen-model', messages: [{ role: 'user', content: 'X' }] })
  const reset = await api('/__admin/reset', { method: 'POST' })
  assert.equal(reset.status, 200)
  assert.equal(reset.payload.ok, true)
  const behavior = await api('/__admin/behavior')
  assert.deepEqual(behavior.payload, {
    routes: [],
    defaultReply: '默认测试回答',
    defaultDelayMs: 0,
    defaultStatus: 200,
  })
  assert.equal((await api('/__admin/requests')).payload.count, 0)
  const afterReset = await completion({ model: 'frozen-model', messages: [{ role: 'user', content: 'X' }] })
  assert.equal(afterReset.status, 200)
  assert.equal(afterReset.payload.choices[0].message.content, '默认测试回答')
})

test('unknown path returns 404 and invalid behavior patch returns 400', async () => {
  const notFound = await api('/internal/v1/executor/runs/claim')
  assert.equal(notFound.status, 404)
  assert.equal(notFound.payload.error.message, 'not found')
  const invalid = await api('/__admin/behavior', { method: 'POST', body: JSON.stringify({ routes: 'oops' }) })
  assert.equal(invalid.status, 400)
  const badJson = await api('/__admin/behavior', { method: 'POST', body: '{not-json' })
  assert.equal(badJson.status, 400)
})
