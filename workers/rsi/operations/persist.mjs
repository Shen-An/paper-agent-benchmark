// `rsi.persist-round` and `rsi.experiment-status` custom operation plugins.
//
// `persistRound` synthesizes the canonical `selector_reason` JSON object for
// the three outcome kinds, resolves Memory/Reflection version labels from ARSI
// facts, and upserts the round through the platform `/rounds/persist` endpoint.

import {
  persistRoundContract,
  experimentStatusContract,
} from '../lib/custom-contracts.mjs';
import { sha256Hex } from '../lib/canonical-digest.mjs';
import { synthesizeSkippedSelectorReason } from '../lib/dec05.mjs';
import { platformRequest } from './http.mjs';

const TERMINAL_EVOLUTION_STATUSES = new Set(['activated', 'updated', 'no-change']);

function safeJsonArray(text) {
  if (Array.isArray(text)) return text;
  if (typeof text !== 'string' || !text.trim()) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Resolve version attribution from ARSI facts. Never throws: `context.facts`
 * may be unavailable in some runtime/doctor contexts, in which case all
 * version strings are returned empty (persisted as `null` on the platform).
 *
 * When Memory is enabled but no evolution snapshot has been recorded yet,
 * `mem-initial` is used as the initial snapshot label.
 */
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

async function reflectionIsEnabled(facts, context) {
  try {
    if (!facts || typeof facts.read !== 'function' || !context?.experimentId) return null;
    const def = await facts.read('definitions', String(context.experimentId));
    if (def && def.recipe && Object.prototype.hasOwnProperty.call(def.recipe, 'reflection')) {
      return def.recipe.reflection !== false && def.recipe.reflection !== null;
    }
    if (def && def.reflection === null) return false;
  } catch {
    // Definitions unavailable: fall back to the proposer prompt content hash.
  }
  return null;
}

async function readInitialProposerPrompt(context) {
  try {
    const root = context?.rootDirectory;
    if (!root) return '';
    const fs = await import('node:fs');
    const path = await import('node:path');
    const file = path.join(String(root), 'proposer.md');
    if (!fs.existsSync(file)) return '';
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/**
 * Resolve version attribution from ARSI facts. Never throws: `context.facts`
 * may be unavailable in some runtime/doctor contexts, in which case all
 * version strings are returned empty (persisted as `null` on the platform).
 *
 * Attribution rules (see specs/011 FR-007 and AC-M6-03):
 *  - `memory_version`: the latest Memory evolution terminal record that existed
 *    before this round's `propose` call. Upstream ARSI currently never sets
 *    `memoryRef` on evolution records, so when it is absent we hash the
 *    cumulative Memory change log (`changes`) observed up to that propose call:
 *    identical memory state -> identical label, a Memory update -> new label.
 *    With no Memory changes at all the label is `mem-initial`.
 *  - `reflection_version`: hash of the revisionRef the proposer call actually
 *    read. The first round has no revisionRef yet (Reflection creates its
 *    initial snapshot at the first loop-iteration boundary, after R1 propose),
 *    so we hash the initial proposer prompt content instead, exactly as the
 *    spec allows (`ref-<sha256(content)[:12]>`). Reflection disabled -> empty.
 */
export async function resolveVersions(context, _input = {}) {
  const empty = {
    memoryVersion: '',
    reflectionVersion: '',
    proposeCallId: '',
    proposerRevisionRef: '',
    memoryVersionSource: '',
    reflectionVersionSource: '',
    optimizerModel: '',
  };
  try {
    const facts = context?.facts;
    if (!facts || typeof facts.list !== 'function') return empty;

    let proposeCallId = '';
    let proposerRevisionRef = '';
    let proposeStartedAt = '';
    try {
      const calls = await facts.list('calls');
      if (Array.isArray(calls)) {
        const sortedCalls = calls
          .filter((rec) => rec && typeof rec === 'object')
          .sort((a, b) => String(a.startedAt || '').localeCompare(String(b.startedAt || '')));
        for (const rec of sortedCalls) {
          if ((rec.bindingId || rec.binding) !== 'proposer') continue;
          if (rec.status !== 'succeeded') continue;
          proposeCallId = String(rec.callId || rec.id || '');
          proposerRevisionRef = typeof rec.revisionRef === 'string' ? rec.revisionRef : '';
          proposeStartedAt = typeof rec.startedAt === 'string' ? rec.startedAt : '';
        }
      }
    } catch {
      // Calls fact unavailable: leave version attribution empty.
    }

    const proposeMs = proposeStartedAt ? Date.parse(proposeStartedAt) : NaN;
    const beforePropose = (rec) => {
      if (!Number.isFinite(proposeMs)) return true;
      const started = typeof rec?.startedAt === 'string' ? Date.parse(rec.startedAt) : NaN;
      if (!Number.isFinite(started)) return true;
      return started <= proposeMs;
    };

    // --- Reflection version ---
    let reflectionVersion = '';
    let reflectionVersionSource = '';
    if (proposerRevisionRef) {
      reflectionVersion = `ref-${sha256Hex(String(proposerRevisionRef)).slice(0, 12)}`;
      reflectionVersionSource = 'proposer-call-revisionRef';
    } else {
      const enabled = await reflectionIsEnabled(facts, context);
      if (enabled !== false) {
        const prompt = await readInitialProposerPrompt(context);
        if (prompt) {
          reflectionVersion = `ref-${sha256Hex(prompt).slice(0, 12)}`;
          reflectionVersionSource = 'initial-proposer-prompt-content';
        }
      }
    }

    // --- Memory version ---
    let memoryVersion = '';
    let memoryVersionSource = '';
    try {
      const runs = await facts.list('evolution-runs');
      if (Array.isArray(runs)) {
        const memoryRuns = runs
          .filter((rec) => rec && typeof rec === 'object')
          .filter((rec) => rec.kind === undefined || rec.kind === 'memory')
          .filter(beforePropose)
          .sort((a, b) => String(a.startedAt || '').localeCompare(String(b.startedAt || '')));

        let latestRef = '';
        for (const rec of memoryRuns) {
          if (!rec.memoryRef) continue;
          if (!TERMINAL_EVOLUTION_STATUSES.has(rec.status)) continue;
          latestRef = String(rec.memoryRef);
        }
        if (latestRef) {
          memoryVersion = `mem-${sha256Hex(latestRef).slice(0, 12)}`;
          memoryVersionSource = 'evolution-memoryRef';
        } else {
          // Cumulative change log up to this propose call. Each record's
          // `changes` is the full list produced by that Memory cycle; take the
          // latest cumulative list (or concatenate when each cycle only carries
          // its own delta).
          let changes = [];
          let sawChanges = false;
          for (const rec of memoryRuns) {
            if (!TERMINAL_EVOLUTION_STATUSES.has(rec.status)) continue;
            if (Array.isArray(rec.changes)) {
              sawChanges = true;
              changes = changes.concat(rec.changes);
            }
          }
          if (sawChanges && changes.length > 0) {
            memoryVersion = `mem-${sha256Hex(canonicalJson(changes)).slice(0, 12)}`;
            memoryVersionSource = 'memory-changes-log';
          } else {
            memoryVersion = 'mem-initial';
            memoryVersionSource = 'initial-empty-memory';
          }
        }
      } else {
        memoryVersion = 'mem-initial';
        memoryVersionSource = 'initial-empty-memory';
      }
    } catch {
      // Evolution-runs fact unavailable: leave memory version empty.
    }
    if (!memoryVersion) memoryVersion = 'mem-initial';

    return {
      memoryVersion,
      reflectionVersion,
      proposeCallId,
      proposerRevisionRef,
      memoryVersionSource,
      reflectionVersionSource,
      optimizerModel: String(process.env.OPTIMIZER_MODEL || ''),
    };
  } catch {
    return empty;
  }
}

export const persistRoundDefinition = {
  id: 'rsi.persist-round',
  description: 'Persist one completed RSI round with canonical selector_reason',
  contract: persistRoundContract,
  configSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['platformBaseUrl', 'experimentId'],
    properties: {
      platformBaseUrl: { type: 'string', minLength: 1 },
      experimentId: { type: 'string', minLength: 1 },
      runnerTokenEnv: {
        type: 'string',
        default: 'PAPER_AGENT_RSI_RUNNER_TOKEN',
      },
      regressionTolerance: {
        type: 'integer',
        minimum: 0,
        default: 0,
      },
      guardCaseIds: {
        type: 'array',
        items: { type: 'string' },
        default: [],
      },
    },
  },
  async create(config) {
    const path = `/internal/v1/rsi/experiments/${encodeURIComponent(config.experimentId)}/rounds/persist`;
    const regressionTolerance = config.regressionTolerance ?? 0;
    const guardCaseIds = config.guardCaseIds ?? [];

    return {
      async execute(input, context) {
        context.signal?.throwIfAborted?.();

        let selectorReasonObj;
        let selectorReasonCode;
        let accepted;
        let candidateVersion;
        let candidateDiff;

        if (input.outcomeKind === 'SELECTED') {
          selectorReasonObj = await context.artifacts.readJson(input.selectorDecisionRef);
          if (!selectorReasonObj || typeof selectorReasonObj !== 'object') {
            throw new Error('SELECTED outcome requires a valid selectorDecisionRef');
          }
          accepted = Boolean(input.selectorAccepted && selectorReasonObj.accepted);
          selectorReasonCode = String(
            selectorReasonObj.reasonCode || (accepted ? 'ACCEPTED' : 'REJECTED'),
          );
          candidateVersion = input.roundCandidateVersion;
          candidateDiff = safeJsonArray(input.diffJson);
        } else if (input.outcomeKind === 'NO_CHANGE') {
          selectorReasonObj = synthesizeSkippedSelectorReason({
            reasonCode: 'NO_EFFECTIVE_CHANGE',
            regressionTolerance,
            guardCaseIds,
            note: 'No effective candidate change proposed; parent retained',
          });
          accepted = false;
          selectorReasonCode = 'NO_EFFECTIVE_CHANGE';
          candidateVersion = input.parentVersion;
          candidateDiff = [];
        } else if (input.outcomeKind === 'GUARD_REJECTED') {
          selectorReasonObj = synthesizeSkippedSelectorReason({
            reasonCode: 'TARGET_VIOLATION',
            regressionTolerance,
            guardCaseIds,
            guardDetailCode: input.guardDetailCode,
            note: 'Candidate rejected by Target/diff guard before validation; parent retained',
          });
          accepted = false;
          selectorReasonCode = 'TARGET_VIOLATION';
          candidateVersion = input.roundCandidateVersion;
          candidateDiff = safeJsonArray(input.diffJson);
        } else {
          throw new Error(`Unsupported outcomeKind: ${String(input.outcomeKind)}`);
        }

        const {
          memoryVersion, reflectionVersion, proposeCallId, proposerRevisionRef,
          memoryVersionSource, reflectionVersionSource, optimizerModel,
        } = await resolveVersions(context, input);

        const body = {
          roundNo: input.roundNo,
          parentVersion: input.parentVersion,
          candidateVersion,
          candidateDiff,
          selectorReason: JSON.stringify(selectorReasonObj),
          selectorReasonCode,
          status: 'COMPLETED',
          memoryVersion: memoryVersion || null,
          reflectionVersion: reflectionVersion || null,
          summary: JSON.stringify({
            proposeCallId,
            proposerRevisionRef,
            outcomeKind: input.outcomeKind,
            memoryVersion: memoryVersion || null,
            reflectionVersion: reflectionVersion || null,
            optimizerModel: optimizerModel || null,
            memoryVersionSource: memoryVersionSource || null,
            reflectionVersionSource: reflectionVersionSource || null,
          }),
          accepted,
        };

        const resp = await platformRequest(config, {
          method: 'POST',
          path,
          body,
          signal: context.signal,
        });

        return {
          recorded: true,
          accepted,
          selectedRoundNo: Number.isInteger(resp?.selectedRoundNo) ? resp.selectedRoundNo : 0,
          nextIncumbentRef: accepted ? input.candidateRef : input.parentCandidateRef,
          nextMeasurementRef: accepted ? input.candidateValidationRef : input.parentMeasurementRef,
          memoryVersion: memoryVersion || '',
          reflectionVersion: reflectionVersion || '',
        };
      },
    };
  },
};

export const experimentStatusDefinition = {
  id: 'rsi.experiment-status',
  description: 'Advance platform RSI experiment execution status',
  contract: experimentStatusContract,
  configSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['platformBaseUrl', 'experimentId'],
    properties: {
      platformBaseUrl: { type: 'string', minLength: 1 },
      experimentId: { type: 'string', minLength: 1 },
      runnerTokenEnv: {
        type: 'string',
        default: 'PAPER_AGENT_RSI_RUNNER_TOKEN',
      },
    },
  },
  async create(config) {
    const path = `/internal/v1/rsi/experiments/${encodeURIComponent(config.experimentId)}/status`;

    return {
      async execute(input, context) {
        context.signal?.throwIfAborted?.();
        const resp = await platformRequest(config, {
          method: 'POST',
          path,
          body: {
            targetStatus: input.targetStatus,
            reason: input.reason,
          },
          signal: context.signal,
        });
        const executionStatus =
          typeof resp?.executionStatus === 'string' && resp.executionStatus
            ? resp.executionStatus
            : input.targetStatus;
        return { ok: true, executionStatus };
      },
    };
  },
};
