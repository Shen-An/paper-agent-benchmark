import { createPaperAgentSkillProvider, PROJECT_SKILL_PROVIDER_NAME } from './skill-provider.js'

export const name = 'paper-benchmark-preview'
export { PROJECT_SKILL_PROVIDER_NAME }

export const DEFAULT_CONFIG = Object.freeze({
  profile: 'shared',
  defaultView: 'benchmark',
  platformBaseUrl: '',
  devAdminUser: '',
  devAdminRole: '',
})

export const PLATFORM_PROXY_PREFIX = '/paper-agent-platform'
const MAX_PROXY_BODY_BYTES = 1024 * 1024
const MAX_PROXY_RESPONSE_BYTES = 10 * 1024 * 1024
const VALID_VIEWS = new Set(['benchmark', 'workspace'])
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

const PROXY_ALLOWLIST = [
  { methods: new Set(['GET', 'HEAD']), pattern: /^\/agents$/ },
  { methods: new Set(['GET', 'HEAD']), pattern: /^\/agents\/[^/]+\/releases$/ },
  { methods: new Set(['GET', 'HEAD', 'POST']), pattern: /^\/model-deployments$/ },
  { methods: new Set(['GET', 'HEAD']), pattern: /^\/model-deployments\/[^/]+$/ },
  { methods: new Set(['GET', 'HEAD', 'POST']), pattern: /^\/benchmark-cases$/ },
  { methods: new Set(['GET', 'HEAD', 'PUT', 'DELETE']), pattern: /^\/benchmark-cases\/(?!import$)[^/]+$/ },
  { methods: new Set(['POST']), pattern: /^\/benchmark-cases\/[^/]+\/(submit|review|versions)$/ },
  { methods: new Set(['POST']), pattern: /^\/benchmark-cases\/import$/ },
  { methods: new Set(['GET', 'HEAD', 'POST']), pattern: /^\/benchmark-suites$/ },
  { methods: new Set(['GET', 'HEAD', 'PUT', 'DELETE']), pattern: /^\/benchmark-suites\/[^/]+$/ },
  { methods: new Set(['POST']), pattern: /^\/benchmark-suites\/[^/]+\/versions$/ },
  { methods: new Set(['GET', 'HEAD', 'POST']), pattern: /^\/benchmark-runs$/ },
  { methods: new Set(['GET', 'HEAD']), pattern: /^\/benchmark-runs\/[^/]+$/ },
  { methods: new Set(['POST']), pattern: /^\/benchmark-runs\/[^/]+\/(cancel|rerun)$/ },
  { methods: new Set(['POST']), pattern: /^\/benchmark-runs\/[^/]+\/results\/[^/]+\/review$/ },
  { methods: new Set(['GET', 'HEAD']), pattern: /^\/benchmark-runs\/[^/]+\/results\/[^/]+\/evidence\/[^/]+$/ },
  { methods: new Set(['GET', 'HEAD']), pattern: /^\/benchmark-runs\/[^/]+\/evidence\/[^/]+$/ },
  { methods: new Set(['GET', 'HEAD']), pattern: /^\/rsi-experiments$/ },
  { methods: new Set(['GET', 'HEAD']), pattern: /^\/rsi-experiments\/[^/]+$/ },
  { methods: new Set(['GET', 'HEAD']), pattern: /^\/rsi-experiments\/[^/]+\/runs$/ },
  { methods: new Set(['POST']), pattern: /^\/rsi-experiments\/[^/]+\/cancel$/ },
]

/**
 * Resolve raw Cordis config passed from cordis.patch.yml or --patch overlays.
 * Falls back safely to DEFAULT_CONFIG when keys are omitted or invalid.
 *
 * @param {Record<string, unknown> | undefined | null} rawConfig
 * @returns {{ profile: string, defaultView: 'benchmark' | 'workspace', platformBaseUrl: string, devAdminUser: string, devAdminRole: string }}
 */
export function resolvePluginConfig(rawConfig) {
  const input = rawConfig && typeof rawConfig === 'object' ? rawConfig : {}
  const profile = typeof input.profile === 'string' && input.profile.trim().length > 0
    ? input.profile.trim()
    : DEFAULT_CONFIG.profile
  const defaultView = typeof input.defaultView === 'string' && VALID_VIEWS.has(input.defaultView)
    ? input.defaultView
    : DEFAULT_CONFIG.defaultView
  const platformBaseUrl = typeof input.platformBaseUrl === 'string'
    ? input.platformBaseUrl.trim().replace(/\/+$/, '')
    : DEFAULT_CONFIG.platformBaseUrl
  const devAdminUser = typeof input.devAdminUser === 'string'
    ? input.devAdminUser.trim()
    : DEFAULT_CONFIG.devAdminUser
  const devAdminRole = typeof input.devAdminRole === 'string'
    ? input.devAdminRole.trim()
    : DEFAULT_CONFIG.devAdminRole
  return { profile, defaultView, platformBaseUrl, devAdminUser, devAdminRole }
}

function validatePlatformBaseUrl(rawBaseUrl, hasDevAdminHeaders) {
  if (!rawBaseUrl) return null
  let parsed
  try {
    parsed = new URL(rawBaseUrl)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null
  if (hasDevAdminHeaders && !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return null
  }
  return parsed.toString().replace(/\/+$/, '')
}

function writeProxyJson(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(JSON.stringify(payload))
}

/**
 * Extract the HTTP rejection status from either DSH 0.2.x `requestRejection`
 * or DSH 0.4 `admit` connection trust APIs.
 */
function requestConnectionRejection(connection, request) {
  if (typeof connection?.requestRejection === 'function') {
    return connection.requestRejection(request)
  }
  if (typeof connection?.admit === 'function') {
    const admission = connection.admit({
      headers: request?.headers,
      method: request?.method,
      url: request?.url,
      signal: request?.signal,
      socket: request?.socket ? { destroyed: Boolean(request.socket.destroyed) } : undefined,
    })
    if (admission && typeof admission === 'object' && 'rejection' in admission) {
      return admission.rejection
    }
    if (admission && typeof admission === 'object' && 'peer' in admission) {
      return undefined
    }
    return 503
  }
  return 503
}

function matchAllowedRoute(pathname, method) {
  if (/(\.\.|\\|%2e|%2f|%5c|%00)/i.test(pathname)) return 'DENIED'
  let pathMatched = false
  for (const rule of PROXY_ALLOWLIST) {
    if (rule.pattern.test(pathname)) {
      pathMatched = true
      if (rule.methods.has(method)) return 'ALLOWED'
    }
  }
  return pathMatched ? 'METHOD_NOT_ALLOWED' : 'DENIED'
}

async function readProxyBody(request) {
  if (typeof request?.[Symbol.asyncIterator] !== 'function') return undefined
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.byteLength
    if (size > MAX_PROXY_BODY_BYTES) {
      const error = new Error('请求体超过 1 MiB 限制')
      error.code = 'BODY_TOO_LARGE'
      throw error
    }
    chunks.push(buffer)
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined
}

async function readBoundedResponse(upstream, maxBytes) {
  const contentLength = Number(upstream.headers?.get?.('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    const error = new Error('上游响应体超过允许上限')
    error.code = 'RESPONSE_TOO_LARGE'
    throw error
  }
  if (upstream.body && typeof upstream.body.getReader === 'function') {
    const reader = upstream.body.getReader()
    const chunks = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const buf = Buffer.from(value)
        total += buf.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => {})
          const error = new Error('上游响应体超过允许上限')
          error.code = 'RESPONSE_TOO_LARGE'
          throw error
        }
        chunks.push(buf)
      }
    } finally {
      reader.releaseLock?.()
    }
    return Buffer.concat(chunks)
  }
  const buffer = Buffer.from(await upstream.arrayBuffer())
  if (buffer.byteLength > maxBytes) {
    const error = new Error('上游响应体超过允许上限')
    error.code = 'RESPONSE_TOO_LARGE'
    throw error
  }
  return buffer
}

/**
 * Create the same-origin DSH Host proxy used by the browser maintenance console.
 * The browser never holds the platform admin headers; the local host injects them
 * only after host connection verification passes (fail-closed).
 *
 * @param {{ platformBaseUrl?: string, devAdminUser?: string, devAdminRole?: string }} config
 * @param {{ fetchImpl?: Function, timeoutMs?: number, maxResponseBytes?: number, logger?: { warn?: Function } }} [deps]
 */
export function createPlatformProxyHandler(config, deps = {}) {
  const rawBaseUrl = typeof config?.platformBaseUrl === 'string'
    ? config.platformBaseUrl.trim().replace(/\/+$/, '')
    : ''
  const hasDevAdminHeaders = Boolean(config?.devAdminUser || config?.devAdminRole)
  const baseUrl = validatePlatformBaseUrl(rawBaseUrl, hasDevAdminHeaders)
  const fetchImpl = deps.fetchImpl || globalThis.fetch
  const timeoutMs = deps.timeoutMs || 15000
  const maxResponseBytes = deps.maxResponseBytes || MAX_PROXY_RESPONSE_BYTES
  const logger = deps.logger || null

  return async function handlePlatformProxy(request, response, webCtx) {
    if (!rawBaseUrl) {
      writeProxyJson(response, 503, {
        status: 503,
        code: 'PLATFORM_PROXY_DISABLED',
        title: '平台后端代理未启用',
        detail: '请在 DSH profile 中配置 platformBaseUrl。',
      })
      return
    }
    if (!baseUrl) {
      writeProxyJson(response, 503, {
        status: 503,
        code: 'PLATFORM_PROXY_MISCONFIGURED',
        title: '平台代理配置不合法',
        detail: 'platformBaseUrl 必须为合法 HTTP/HTTPS 地址；启用 devAdmin 头注入时仅允许本机回环地址。',
      })
      return
    }
    // Cordis `ctx.inject` passes the injected services directly; prefer that facade
    // over `get('connection')`, whose 0.4 service resolves `connection:authentication`
    // from the caller's injected dependencies.
    const connection = webCtx?.connection
      ?? (typeof webCtx?.get === 'function' ? webCtx.get('connection') : undefined)
    if (!connection || (typeof connection.requestRejection !== 'function' && typeof connection.admit !== 'function')) {
      writeProxyJson(response, 503, {
        status: 503,
        code: 'PLATFORM_PROXY_AUTH_UNAVAILABLE',
        title: '宿主连接鉴权服务未就绪',
        detail: '代理默认拒绝访问，请稍后重试。',
      })
      return
    }
    let rejection
    try {
      rejection = requestConnectionRejection(connection, request)
    } catch (error) {
      if (logger && typeof logger.warn === 'function') {
        logger.warn('platform proxy connection admission failed: %s', error instanceof Error ? error.stack || error.message : String(error))
      }
      writeProxyJson(response, 503, {
        status: 503,
        code: 'PLATFORM_PROXY_AUTH_UNAVAILABLE',
        title: '宿主连接鉴权服务未就绪',
        detail: '代理默认拒绝访问，请稍后重试。',
      })
      return
    }
    if (rejection) {
      response.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' })
      response.end(rejection === 401 ? 'unauthorized' : 'forbidden')
      return
    }

    let requestUrl
    try {
      requestUrl = new URL(request.url || '/', 'http://dsh.invalid')
    } catch {
      writeProxyJson(response, 400, { status: 400, code: 'INVALID_PROXY_REQUEST', title: '请求 URL 非法' })
      return
    }
    if (requestUrl.pathname !== PLATFORM_PROXY_PREFIX && !requestUrl.pathname.startsWith(`${PLATFORM_PROXY_PREFIX}/`)) {
      writeProxyJson(response, 404, { status: 404, code: 'NOT_FOUND', title: '代理路径不存在' })
      return
    }
    const suffix = requestUrl.pathname.slice(PLATFORM_PROXY_PREFIX.length) || '/'
    const method = String(request.method || 'GET').toUpperCase()
    const routeCheck = matchAllowedRoute(suffix, method)
    if (routeCheck === 'DENIED') {
      writeProxyJson(response, 404, { status: 404, code: 'NOT_FOUND', title: '平台接口不在代理白名单内' })
      return
    }
    if (routeCheck === 'METHOD_NOT_ALLOWED') {
      writeProxyJson(response, 405, { status: 405, code: 'METHOD_NOT_ALLOWED', title: '代理不允许该 HTTP 方法' })
      return
    }
    if (typeof fetchImpl !== 'function') {
      writeProxyJson(response, 503, {
        status: 503,
        code: 'PLATFORM_PROXY_UNAVAILABLE',
        title: '当前运行环境不支持平台代理',
      })
      return
    }

    const headers = { accept: request.headers?.accept || 'application/json' }
    if (request.headers?.['content-type']) headers['content-type'] = request.headers['content-type']
    if (request.headers?.['idempotency-key']) headers['idempotency-key'] = request.headers['idempotency-key']
    if (config?.devAdminUser) headers['X-Paper-Agent-User'] = config.devAdminUser
    if (config?.devAdminRole) headers['X-Paper-Agent-Role'] = config.devAdminRole
    let body
    if (method !== 'GET' && method !== 'HEAD') {
      try {
        body = await readProxyBody(request)
      } catch (error) {
        const status = error.code === 'BODY_TOO_LARGE' ? 413 : 400
        writeProxyJson(response, status, { status, code: error.code || 'INVALID_PROXY_REQUEST', title: error.message })
        return
      }
    }

    const target = `${baseUrl}/api/v1/admin${suffix}${requestUrl.search}`
    try {
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(timeoutMs)
        : undefined
      const upstream = await fetchImpl(target, { method, headers, body, signal, redirect: 'manual' })
      const responseBody = method === 'HEAD' ? undefined : await readBoundedResponse(upstream, maxResponseBytes)
      const responseHeaders = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
      const contentType = upstream.headers?.get?.('content-type')
      if (contentType) responseHeaders['content-type'] = contentType
      const contentDisposition = upstream.headers?.get?.('content-disposition')
      if (contentDisposition) responseHeaders['content-disposition'] = contentDisposition
      const evidenceSha256 = upstream.headers?.get?.('x-paper-agent-evidence-sha256')
      if (evidenceSha256) responseHeaders['x-paper-agent-evidence-sha256'] = evidenceSha256
      response.writeHead(upstream.status, responseHeaders)
      response.end(responseBody)
    } catch (error) {
      if (logger && typeof logger.warn === 'function') {
        logger.warn('platform proxy upstream failure: %s', error instanceof Error ? error.message : String(error))
      }
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        writeProxyJson(response, 504, {
          status: 504,
          code: 'PLATFORM_TIMEOUT',
          title: '平台后端响应超时',
          detail: '上游平台请求超时，请稍后重试。',
        })
        return
      }
      if (error?.code === 'RESPONSE_TOO_LARGE') {
        writeProxyJson(response, 502, {
          status: 502,
          code: 'RESPONSE_TOO_LARGE',
          title: '平台响应体过大',
          detail: '上游返回内容超出代理大小上限。',
        })
        return
      }
      writeProxyJson(response, 502, {
        status: 502,
        code: 'PLATFORM_UNAVAILABLE',
        title: '平台后端不可用',
        detail: '无法连接到平台后端服务，请检查服务运行状态。',
      })
    }
  }
}

/**
 * Host activation entry.
 * Accepts Cordis config overrides without external runtime dependencies.
 * Returns void to respect Cordis fiber lifecycle semantics.
 *
 * @param {any} ctx
 * @param {Record<string, unknown>} [config]
 */
export function apply(ctx, config) {
  const effectiveConfig = resolvePluginConfig(config)
  const logger = typeof ctx?.logger === 'function' ? ctx.logger(name) : null
  if (logger && typeof logger.debug === 'function') {
    logger.debug('activated with profile=%s defaultView=%s', effectiveConfig.profile, effectiveConfig.defaultView)
  }
  if (!ctx) return

  const registerSkills = (skillCtx) => {
    const skills = skillCtx?.skills || (typeof skillCtx?.get === 'function' ? skillCtx.get('skills') : undefined)
    if (!skills || typeof skills.registerProvider !== 'function') return
    if (typeof skillCtx.effect === 'function') {
      skillCtx.effect(
        () => skills.registerProvider(() => createPaperAgentSkillProvider({ logger })),
        'paper-agent-project: skills',
      )
    } else {
      skills.registerProvider(() => createPaperAgentSkillProvider({ logger }))
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['skills'], registerSkills)
  } else if (ctx.skills) {
    registerSkills(ctx)
  }

  if (!effectiveConfig.platformBaseUrl) return

  const register = (webCtx) => {
    const webServer = webCtx?.webServer || (typeof webCtx?.get === 'function' ? webCtx.get('webServer') : undefined)
    if (!webServer || typeof webServer.register !== 'function') return
    const handler = createPlatformProxyHandler(effectiveConfig, { logger })
    const route = { kind: 'prefix', path: PLATFORM_PROXY_PREFIX, handler: (req, res) => handler(req, res, webCtx) }
    if (typeof webCtx.effect === 'function') {
      webCtx.effect(() => webServer.register(route), 'paper-agent-platform: proxy route')
    } else {
      webServer.register(route)
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer', 'connection', 'connection:authentication'], register)
  } else if (ctx.webServer) {
    register(ctx)
  }
}
