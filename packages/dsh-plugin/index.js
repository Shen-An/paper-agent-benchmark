export const name = 'paper-benchmark-preview'

export const DEFAULT_CONFIG = Object.freeze({
  profile: 'shared',
  defaultView: 'benchmark',
})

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
  return { profile, defaultView }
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
}
