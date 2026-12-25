export const name = 'paper-benchmark-preview'

export const DEFAULT_CONFIG = Object.freeze({
  profile: 'shared',
  defaultView: 'benchmark',
  platformBaseUrl: '',
  devAdminUser: '',
  devAdminRole: '',
})

export const PLATFORM_PROXY_PREFIX = '/paper-agent-platform'
const PLATFORM_PROXY_PATHS = ['/benchmark-cases', '/benchmark-suites', '/agents', '/model-deployments', '/benchmark-runs', '/rsi-experiments']
const MAX_PROXY_BODY_BYTES = 1024 * 1024
const VALID_VIEWS = new Set(['benchmark', 'workspace'])

/**
 * Resolve raw Cordis config passed from cordis.patch.yml or --patch overlays.
 * Falls back safely to DEFAULT_CONFIG when keys are omitted or invalid.
 *
 * @param {Record<string, unknown> | undefined | null} rawConfig
 * @returns {{ profile: string, defaultView: 'benchmark' | 'workspace' }}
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

function writeProxyJson(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(payload))
}

function allowedProxyPath(pathname) {
  // Reject raw or percent-encoded traversal/backslashes before joining the admin prefix.
  if (/(\.\.|\\|%2e|%2f|%5c)/i.test(pathname)) return false
  return PLATFORM_PROXY_PATHS.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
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

/**
 * Create the same-origin DSH Host proxy used by the browser maintenance console.
 * The browser never holds the platform admin headers; the local host injects them.
 *
 * @param {{ platformBaseUrl?: string, devAdminUser?: string, devAdminRole?: string }} config
 * @param {{ fetchImpl?: Function, timeoutMs?: number }} [deps]
 */
export function createPlatformProxyHandler(config, deps = {}) {
  const baseUrl = typeof config?.platformBaseUrl === 'string'
    ? config.platformBaseUrl.trim().replace(/\/+$/, '')
    : ''
  const fetchImpl = deps.fetchImpl || globalThis.fetch
  const timeoutMs = deps.timeoutMs || 15000

  return async function handlePlatformProxy(request, response, webCtx) {
    if (!baseUrl) {
      writeProxyJson(response, 503, {
        status: 503,
        code: 'PLATFORM_PROXY_DISABLED',
        title: '平台后端代理未启用',
        detail: '请在 DSH profile 中配置 platformBaseUrl。',
      })
      return
    }
    const connection = typeof webCtx?.get === 'function' ? webCtx.get('connection') : webCtx?.connection
    if (connection && typeof connection.requestRejection === 'function') {
      const rejection = connection.requestRejection(request)
      if (rejection) {
        response.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' })
        response.end(rejection === 401 ? 'unauthorized' : 'forbidden')
        return
      }
    }
    const requestUrl = new URL(request.url || '/', 'http://dsh.invalid')
    if (requestUrl.pathname !== PLATFORM_PROXY_PREFIX && !requestUrl.pathname.startsWith(`${PLATFORM_PROXY_PREFIX}/`)) {
      writeProxyJson(response, 404, { status: 404, code: 'NOT_FOUND', title: '代理路径不存在' })
      return
    }
    const suffix = requestUrl.pathname.slice(PLATFORM_PROXY_PREFIX.length) || '/'
    if (!allowedProxyPath(suffix)) {
      writeProxyJson(response, 404, { status: 404, code: 'NOT_FOUND', title: '平台接口不在代理白名单内' })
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

    const method = String(request.method || 'GET').toUpperCase()
    const headers = { accept: request.headers?.accept || 'application/json' }
    if (request.headers?.['content-type']) headers['content-type'] = request.headers['content-type']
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
      const upstream = await fetchImpl(target, { method, headers, body, signal })
      const responseBody = method === 'HEAD' ? undefined : Buffer.from(await upstream.arrayBuffer())
      const responseHeaders = { 'cache-control': 'no-store' }
      const contentType = upstream.headers?.get?.('content-type')
      if (contentType) responseHeaders['content-type'] = contentType
      response.writeHead(upstream.status, responseHeaders)
      response.end(responseBody)
    } catch (error) {
      writeProxyJson(response, 502, {
        status: 502,
        code: 'PLATFORM_UNAVAILABLE',
        title: '平台后端不可用',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

/**
 * Stage 1 Host activation entry.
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
  if (!effectiveConfig.platformBaseUrl || !ctx) return

  const register = (webCtx) => {
    const webServer = webCtx?.webServer || (typeof webCtx?.get === 'function' ? webCtx.get('webServer') : undefined)
    if (!webServer || typeof webServer.register !== 'function') return
    const handler = createPlatformProxyHandler(effectiveConfig)
    const route = { kind: 'prefix', path: PLATFORM_PROXY_PREFIX, handler: (req, res) => handler(req, res, webCtx) }
    if (typeof webCtx.effect === 'function') {
      webCtx.effect(() => webServer.register(route), 'paper-agent-platform: proxy route')
    } else {
      webServer.register(route)
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], register)
  } else if (ctx.webServer) {
    register(ctx)
  }
}
