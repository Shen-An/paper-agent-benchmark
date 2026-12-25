// Registration entry point for all R06 paper-agent custom operation plugins.
//
// Call `registerPaperOperations(runtime)` before `Recipe.load` / policy
// execution: `runtime.registry.registerOperation` registers each operation's
// contract via `registerContract`, so `require.*.contract` entries resolve with
// matching id and digest.

import { metricSelectorContract } from '../.upstream/arsi-source/dist/src/index.js';
import { paperSelectorDefinition } from './selector.mjs';
import { budgetGuardDefinition, targetGuardDefinition } from './guards.mjs';
import { persistRoundDefinition, experimentStatusDefinition } from './persist.mjs';
import { finalizeDefinition } from './finalize.mjs';

export {
  paperSelectorDefinition,
  budgetGuardDefinition,
  targetGuardDefinition,
  persistRoundDefinition,
  experimentStatusDefinition,
  finalizeDefinition,
};

export const paperOperationIds = Object.freeze([
  paperSelectorDefinition.id,
  budgetGuardDefinition.id,
  targetGuardDefinition.id,
  persistRoundDefinition.id,
  experimentStatusDefinition.id,
  finalizeDefinition.id,
]);

export function registerPaperOperations(
  runtime,
  { metricSelectorContract: selectorContract = metricSelectorContract } = {},
) {
  const definitions = [
    { ...paperSelectorDefinition, contract: selectorContract },
    budgetGuardDefinition,
    targetGuardDefinition,
    persistRoundDefinition,
    experimentStatusDefinition,
    finalizeDefinition,
  ];
  return definitions.map((definition) => runtime.registry.registerOperation(definition));
}
