#!/usr/bin/env node
// Zero-dependency OpenAI-compatible model stub for R16 / 008 E2E verification.
// Wave 2b copies this file verbatim to deploy/compose/model-stub/server.mjs.
// Contract: specs/008-benchmark-run-execution/contracts/compose-eval.md §1.
import http from 'node:http'

const PORT = Number.parseInt(process.env.PORT || '18099', 10)
const HOST = process.env.HOST || '0.0.0.0'
const MAX_REQUESTS = 2000
const DEFAULT_BEHAVIOR = Object.freeze({
  routes: [],
  defaultReply: '默认测试回答',
  defaultDelayMs: 0,
  defaultStatus: 200,
})

// Built-in deterministic probe rule for RSI behavior-directive verification (UC-03).
// Only applies to modelId 'rsi-behavior-probe' when no custom routes are configured;
// frozen-model and all 008 default behaviors remain byte-for-byte unchanged.
const PROBE_MODEL_ID = 'rsi-behavior-probe'
const PROBE_MARKER = 'BEHAVIOR_DIRECTIVE_ALPHA_9'
const DEFAULT_PROBE_APPLIED_REPLY = '[ALPHA_9_APPLIED] 已按要求核对表号与实验条件。'
const DEFAULT_PROBE_BASELINE_REPLY = '基线回答：尚未应用行为约束。'

let behavior = structuredClone(DEFAULT_BEHAVIOR)
let requests = []
let completionSeq = 0

function json(response, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  try {
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': body.length,
    })
    response.end(body)
  } catch {
    // Client may have disconnected during a delayed response; never crash the stub.
  }
}

function extractText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part
      if (part && typeof part === 'object' && (part.type === 'text' || typeof part.text === 'string')) {
        return typeof part.text === 'string' ? part.text : ''
      }
      return ''
    }).join('')
  }
  return content == null ? '' : String(content)
}

function userMessages(body) {
  return Array.isArray(body?.messages)
    ? body.messages.filter((m) => m && m.role === 'user')
    : []
}

function lastUserPrompt(body) {
  const users = userMessages(body)
  return users.length > 0 ? extractText(users[users.length - 1].content) : ''
}

function combinedUserPrompt(body) {
  return userMessages(body).map((m) => extractText(m.content)).join('\n')
}

function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 2))
}

function systemPrompt(body) {
  return Array.isArray(body?.messages)
    ? body.messages.filter((m) => m && m.role === 'system').map((m) => extractText(m.content)).join('\n')
    : ''
}

function hasSystemMatch(route) {
  return route.matchSystemPromptContains !== undefined && route.matchSystemPromptContains !== null
}

function routeMatches(body, route, prompt) {
  if (typeof route.matchModelId === 'string' && route.matchModelId.length > 0 && body?.model !== route.matchModelId) {
    return false
  }
  const needle = route.matchPromptContains
  const hasUserNeedle = typeof needle === 'string' && needle.length > 0
  if (!hasSystemMatch(route)) {
    // Ordinary route: preserve the original matchPromptContains-only semantics exactly.
    return hasUserNeedle && prompt.includes(needle)
  }
  const markers = Array.isArray(route.matchSystemPromptContains)
    ? route.matchSystemPromptContains
    : [route.matchSystemPromptContains]
  const system = systemPrompt(body)
  for (const marker of markers) {
    if (typeof marker !== 'string' || marker.length === 0) continue
    if (!system.includes(marker)) return false
  }
  // If the specialized route also declares a user prompt needle, keep that constraint too.
  return !hasUserNeedle || prompt.includes(needle)
}

function chooseRoute(body) {
  const prompt = combinedUserPrompt(body)
  // Specialized routes (with matchSystemPromptContains) are tried first, in original order.
  for (let i = 0; i < behavior.routes.length; i += 1) {
    const route = behavior.routes[i]
    if (hasSystemMatch(route) && routeMatches(body, route, prompt)) {
      return { index: i, route, builtinReply: null }
    }
  }
  // All other routes keep their original order and original matching condition.
  for (let i = 0; i < behavior.routes.length; i += 1) {
    const route = behavior.routes[i]
    if (hasSystemMatch(route)) continue
    if (routeMatches(body, route, prompt)) {
      return { index: i, route, builtinReply: null }
    }
  }
  if (behavior.routes.length === 0 && body?.model === PROBE_MODEL_ID) {
    const reply = systemPrompt(body).includes(PROBE_MARKER)
      ? DEFAULT_PROBE_APPLIED_REPLY
      : DEFAULT_PROBE_BASELINE_REPLY
    return { index: -1, route: null, builtinReply: reply }
  }
  return { index: -1, route: null, builtinReply: null }
}

function recordRequest(body, matchedRoute) {
  requests.push({
    at: new Date().toISOString(),
    model: body?.model ?? null,
    temperature: body?.temperature ?? null,
    top_p: body?.top_p ?? null,
    max_tokens: body?.max_tokens ?? null,
    max_completion_tokens: body?.max_completion_tokens ?? null,
    stream: !!body?.stream,
    toolsCount: Array.isArray(body?.tools) ? body.tools.length : 0,
    promptPreview: lastUserPrompt(body).slice(0, 300),
    matchedRoute,
  })
  if (requests.length > MAX_REQUESTS) requests = requests.slice(-MAX_REQUESTS)
}

function resolveReply(body, route) {
  const base = route ? String(route.reply ?? '') : String(behavior.defaultReply ?? '')
  if (route?.echoPrompt === true) return lastUserPrompt(body)
  return base.replaceAll('${lastUserPrompt}', lastUserPrompt(body))
}

function sleep(ms) {
  const value = Number(ms)
  if (!Number.isFinite(value) || value <= 0) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, value))
}

function openAiCompletion(body, reply) {
  const created = Math.floor(Date.now() / 1000)
  return {
    id: `chatcmpl-${++completionSeq}`,
    object: 'chat.completion',
    created,
    model: body?.model || behavior.defaultModelId || 'frozen-model',
    choices: [
      { index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' },
    ],
    usage: {
      prompt_tokens: estimateTokens(combinedUserPrompt(body)),
      completion_tokens: estimateTokens(reply),
      total_tokens: estimateTokens(combinedUserPrompt(body)) + estimateTokens(reply),
    },
  }
}

function sseChunk(body, created, delta, finishReason = null, usage = null) {
  const chunk = {
    id: `chatcmpl-${completionSeq}`,
    object: 'chat.completion.chunk',
    created,
    model: body?.model || behavior.defaultModelId || 'frozen-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  }
  if (usage) chunk.usage = usage
  return `data: ${JSON.stringify(chunk)}\n\n`
}

function sendSse(response, body, reply) {
  const created = Math.floor(Date.now() / 1000)
  completionSeq += 1
  const headers = {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  }
  try {
    response.writeHead(200, headers)
    response.write(sseChunk(body, created, { role: 'assistant', content: '' }))
    const text = String(reply || '')
    const step = 32
    if (text.length === 0) {
      response.write(sseChunk(body, created, { content: '' }))
    } else {
      const chunks = []
      for (let i = 0; i < text.length; i += step) chunks.push(text.slice(i, i + step))
      const maxChunks = Math.min(chunks.length, 5)
      const groups = []
      if (maxChunks === 1) {
        groups.push(text)
      } else {
        const size = Math.ceil(text.length / maxChunks)
        for (let i = 0; i < text.length; i += size) groups.push(text.slice(i, i + size))
      }
      for (const group of groups) response.write(sseChunk(body, created, { content: group }))
    }
    response.write(sseChunk(body, created, {}, 'stop'))
    if (body?.stream_options?.include_usage === true) {
      const usage = {
        prompt_tokens: estimateTokens(combinedUserPrompt(body)),
        completion_tokens: estimateTokens(text),
        total_tokens: estimateTokens(combinedUserPrompt(body)) + estimateTokens(text),
      }
      response.write(`data: ${JSON.stringify({
        id: `chatcmpl-${completionSeq}`,
        object: 'chat.completion.chunk',
        created,
        model: body?.model || behavior.defaultModelId || 'frozen-model',
        choices: [],
        usage,
      })}\n\n`)
    }
    response.write('data: [DONE]\n\n')
    response.end()
  } catch {
    // Client disconnected mid-stream.
  }
}

async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 8 * 1024 * 1024) {
      const error = new Error('request body too large')
      error.status = 413
      throw error
    }
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    const error = new Error('invalid JSON body')
    error.status = 400
    throw error
  }
}

function validateBehavior(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return false
  if ('routes' in patch) {
    if (!Array.isArray(patch.routes)) return false
    for (const route of patch.routes) {
      if (!route || typeof route !== 'object' || Array.isArray(route)) return false
      if ('matchPromptContains' in route && typeof route.matchPromptContains !== 'string') return false
      if ('matchModelId' in route && typeof route.matchModelId !== 'string') return false
      if ('matchSystemPromptContains' in route) {
        const markers = route.matchSystemPromptContains
        if (!(typeof markers === 'string'
          || (Array.isArray(markers) && markers.every((m) => typeof m === 'string')))) return false
      }
      if ('reply' in route && typeof route.reply !== 'string') return false
      if ('delayMs' in route && (typeof route.delayMs !== 'number' || !Number.isFinite(route.delayMs) || route.delayMs < 0)) return false
      if ('status' in route && (!Number.isInteger(route.status) || route.status < 100 || route.status > 599)) return false
    }
  }
  if ('defaultReply' in patch && typeof patch.defaultReply !== 'string') return false
  if ('defaultDelayMs' in patch && (typeof patch.defaultDelayMs !== 'number' || !Number.isFinite(patch.defaultDelayMs) || patch.defaultDelayMs < 0)) return false
  if ('defaultStatus' in patch && (!Number.isInteger(patch.defaultStatus) || patch.defaultStatus < 100 || patch.defaultStatus > 599)) return false
  if ('defaultModelId' in patch && typeof patch.defaultModelId !== 'string') return false
  return true
}

function normalizeRoutes(routes) {
  return routes.map((route) => ({
    matchPromptContains: route.matchPromptContains ?? '',
    reply: route.reply ?? '',
    delayMs: route.delayMs ?? 0,
    status: route.status ?? 200,
    ...(typeof route.matchModelId === 'string' && route.matchModelId.length > 0
      ? { matchModelId: route.matchModelId } : {}),
    ...(route.matchSystemPromptContains !== undefined && route.matchSystemPromptContains !== null
      ? { matchSystemPromptContains: route.matchSystemPromptContains } : {}),
    ...(route.echoPrompt === true ? { echoPrompt: true } : {}),
  }))
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url || '/', 'http://stub.invalid')
  const path = url.pathname
  const method = String(request.method || 'GET').toUpperCase()

  try {
    if (method === 'GET' && path === '/v1/models') {
      const modelId = behavior.defaultModelId || 'frozen-model'
      return json(response, 200, {
        object: 'list',
        data: [{ id: modelId, object: 'model', created: 1700000000, owned_by: 'local-stub' }],
      })
    }

    if (method === 'POST' && path === '/v1/chat/completions') {
      const body = await readJsonBody(request)
      const { index, route, builtinReply } = chooseRoute(body)
      recordRequest(body, index)
      const delayMs = route ? (route.delayMs ?? 0) : (behavior.defaultDelayMs ?? 0)
      const status = route ? (route.status ?? 200) : (behavior.defaultStatus ?? 200)
      await sleep(delayMs)
      if (status < 200 || status >= 300) {
        return json(response, status, {
          error: {
            message: `stub forced error ${status}`,
            type: 'upstream_error',
            code: 'STUB_FORCED_ERROR',
          },
          fakeAnswer: '这段假文本绝不应被判成模型回答',
        })
      }
      const reply = builtinReply !== null ? builtinReply : resolveReply(body, route)
      if (body?.stream === true) return sendSse(response, body, reply)
      return json(response, 200, openAiCompletion(body, reply))
    }

    if (method === 'POST' && path === '/__admin/behavior') {
      const patch = await readJsonBody(request)
      if (!validateBehavior(patch)) {
        return json(response, 400, { error: { message: 'invalid behavior patch' } })
      }
      if ('routes' in patch) behavior.routes = normalizeRoutes(patch.routes)
      if ('defaultReply' in patch) behavior.defaultReply = patch.defaultReply
      if ('defaultDelayMs' in patch) behavior.defaultDelayMs = patch.defaultDelayMs
      if ('defaultStatus' in patch) behavior.defaultStatus = patch.defaultStatus
      if ('defaultModelId' in patch) behavior.defaultModelId = patch.defaultModelId
      return json(response, 200, { ok: true, behavior: structuredClone(behavior) })
    }
    if (method === 'GET' && path === '/__admin/behavior') {
      return json(response, 200, structuredClone(behavior))
    }
    if (method === 'GET' && path === '/__admin/requests') {
      return json(response, 200, { count: requests.length, items: structuredClone(requests) })
    }
    if (method === 'POST' && path === '/__admin/requests/clear') {
      requests = []
      return json(response, 200, { ok: true, count: 0 })
    }
    if (method === 'POST' && path === '/__admin/reset') {
      behavior = structuredClone(DEFAULT_BEHAVIOR)
      requests = []
      return json(response, 200, { ok: true })
    }

    console.error(`[model-stub] 404 ${method} ${path}`)
    return json(response, 404, { error: { message: 'not found' } })
  } catch (error) {
    const status = error?.status || 400
    console.error(`[model-stub] ${status} ${method} ${path}: ${error?.message || error}`)
    return json(response, status, { error: { message: error?.message || 'bad request' } })
  }
})

server.listen(PORT, HOST, () => {
  console.log(`[model-stub] listening on ${HOST}:${PORT}`)
})

let shuttingDown = false
function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  const force = setTimeout(() => process.exit(0), 2000)
  force.unref()
  server.close(() => {
    clearTimeout(force)
    process.exit(0)
  })
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
