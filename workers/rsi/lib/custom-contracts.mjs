// R06 custom operation contracts for policy.paper-wikiskill.
//
// Each contract is created with the pinned upstream ARSI `defineContract` so
// the registry digest matches the contract declared by Policy `require` entries
// and by the operation definitions registered before `Recipe.load`.
//
// All object schemas are closed (`additionalProperties: false`) and every
// declared property is required, matching specs/011 §2.1 section 3.

import { defineContract } from '../.upstream/arsi-source/dist/src/index.js';

export const budgetGuardContract = defineContract({
  id: 'contract.rsi-budget-guard',
  input_schema: {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  },
  output_schema: {
    type: 'object',
    properties: {
      budgetOk: { type: 'boolean' },
      reason: { type: 'string' },
      usedCaseExecutions: { type: 'integer', minimum: 0 },
      neededThisRound: { type: 'integer', minimum: 0 },
      hardReserveCases: { type: 'integer', minimum: 0 },
      remainingCases: { type: 'integer' },
    },
    required: [
      'budgetOk',
      'reason',
      'usedCaseExecutions',
      'neededThisRound',
      'hardReserveCases',
      'remainingCases',
    ],
    additionalProperties: false,
  },
});

export const targetGuardContract = defineContract({
  id: 'contract.rsi-target-guard',
  input_schema: {
    type: 'object',
    properties: {
      parentCandidateRef: { type: 'string', minLength: 1 },
      candidateRef: { type: 'string', minLength: 1 },
      proposerStatus: { type: 'string', enum: ['created', 'no-change'] },
      roundNo: { type: 'integer', minimum: 1 },
    },
    required: ['parentCandidateRef', 'candidateRef', 'proposerStatus', 'roundNo'],
    additionalProperties: false,
  },
  output_schema: {
    type: 'object',
    properties: {
      targetOk: { type: 'boolean' },
      hasEffectiveChange: { type: 'boolean' },
      reasonCode: { type: 'string' },
      guardDetailCode: { type: 'string' },
      candidateRef: { type: 'string' },
      candidateVersion: { type: 'string' },
      parentVersion: { type: 'string' },
      rejectedCandidateVersion: { type: 'string' },
      skipOutcomeKind: { type: 'string', enum: ['NO_CHANGE', 'GUARD_REJECTED'] },
      diffJson: { type: 'string' },
    },
    required: [
      'targetOk',
      'hasEffectiveChange',
      'reasonCode',
      'guardDetailCode',
      'candidateRef',
      'candidateVersion',
      'parentVersion',
      'rejectedCandidateVersion',
      'skipOutcomeKind',
      'diffJson',
    ],
    additionalProperties: false,
  },
});

export const persistRoundContract = defineContract({
  id: 'contract.rsi-persist-round',
  input_schema: {
    type: 'object',
    properties: {
      roundNo: { type: 'integer', minimum: 1 },
      parentCandidateRef: { type: 'string' },
      parentVersion: { type: 'string' },
      parentMeasurementRef: { type: 'string' },
      candidateRef: { type: 'string' },
      roundCandidateVersion: { type: 'string' },
      outcomeKind: { type: 'string', enum: ['SELECTED', 'NO_CHANGE', 'GUARD_REJECTED'] },
      selectorDecisionRef: { type: 'string' },
      selectorAccepted: { type: 'boolean' },
      targetOk: { type: 'boolean' },
      diffJson: { type: 'string' },
      candidateValidationRef: { type: 'string' },
      guardDetailCode: { type: 'string' },
    },
    required: [
      'roundNo',
      'parentCandidateRef',
      'parentVersion',
      'parentMeasurementRef',
      'candidateRef',
      'roundCandidateVersion',
      'outcomeKind',
      'selectorDecisionRef',
      'selectorAccepted',
      'targetOk',
      'diffJson',
      'candidateValidationRef',
      'guardDetailCode',
    ],
    additionalProperties: false,
  },
  output_schema: {
    type: 'object',
    properties: {
      recorded: { type: 'boolean' },
      accepted: { type: 'boolean' },
      selectedRoundNo: { type: 'integer', minimum: 0 },
      nextIncumbentRef: { type: 'string' },
      nextMeasurementRef: { type: 'string' },
      memoryVersion: { type: 'string' },
      reflectionVersion: { type: 'string' },
    },
    required: [
      'recorded',
      'accepted',
      'selectedRoundNo',
      'nextIncumbentRef',
      'nextMeasurementRef',
      'memoryVersion',
      'reflectionVersion',
    ],
    additionalProperties: false,
  },
});

export const experimentStatusContract = defineContract({
  id: 'contract.rsi-experiment-status',
  input_schema: {
    type: 'object',
    properties: {
      targetStatus: { type: 'string', minLength: 1 },
      reason: { type: 'string' },
    },
    required: ['targetStatus', 'reason'],
    additionalProperties: false,
  },
  output_schema: {
    type: 'object',
    properties: {
      ok: { type: 'boolean' },
      executionStatus: { type: 'string', minLength: 1 },
    },
    required: ['ok', 'executionStatus'],
    additionalProperties: false,
  },
});

export const finalizeContract = defineContract({
  id: 'contract.rsi-finalize',
  input_schema: {
    type: 'object',
    properties: {
      incumbentCandidateRef: { type: 'string', minLength: 1 },
      testH0MeasurementRef: { type: 'string' },
      testHtMeasurementRef: { type: 'string' },
      stopReason: { type: 'string' },
    },
    required: [
      'incumbentCandidateRef',
      'testH0MeasurementRef',
      'testHtMeasurementRef',
      'stopReason',
    ],
    additionalProperties: false,
  },
  output_schema: {
    type: 'object',
    properties: {
      finalized: { type: 'boolean' },
      executionStatus: { type: 'string', minLength: 1 },
      adoptionStatus: { type: 'string', minLength: 1 },
      testDelta: { type: 'number' },
      testCompleted: { type: 'boolean' },
    },
    required: ['finalized', 'executionStatus', 'adoptionStatus', 'testDelta', 'testCompleted'],
    additionalProperties: false,
  },
});

export const customContracts = Object.freeze({
  budgetGuard: budgetGuardContract,
  targetGuard: targetGuardContract,
  persistRound: persistRoundContract,
  experimentStatus: experimentStatusContract,
  finalize: finalizeContract,
});
