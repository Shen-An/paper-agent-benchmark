// Read-only access to the pinned ARSI build under workers/rsi/.upstream/arsi-source.
//
// Verified exports (against the locked build, dist/src):
//   - dist/src/index.js                       -> agentbenchContract (contract.agentbench)
//   - dist/src/contracts/models/file-tree.js  -> parseFileTree
//   - dist/src/contracts/models/measurement.js -> validateMeasurement, measurementSchema,
//       measurementItemsSchema, measurementEvidenceSchema, evidenceEntrySchema,
//       evaluationFeedbackSchema, metricDefinitionSchema, metricSchema, typedArtifact
//   - dist/src/shared/json.js                 -> digest (canonical JSON SHA-256, same helper
//       used by typedArtifact() for schemaDigest)
//
// Dynamic import() keeps the bridge tolerant of the upstream dist being relocated
// as long as the relative layout stays the same. Top-level await is supported by
// Node 24 ESM, so importers can use these as ordinary named imports.

const distRoot = new URL('../.upstream/arsi-source/dist/src/', import.meta.url);

const rootModule = await import(new URL('index.js', distRoot).href);
const measurementModule = await import(new URL('contracts/models/measurement.js', distRoot).href);
const fileTreeModule = await import(new URL('contracts/models/file-tree.js', distRoot).href);
const jsonModule = await import(new URL('shared/json.js', distRoot).href);

export const agentbenchContract = rootModule.agentbenchContract;
export const defineContract = rootModule.defineContract;
export const Registry = rootModule.Registry;

export const parseFileTree = fileTreeModule.parseFileTree;

export const validateMeasurement = measurementModule.validateMeasurement;
export const measurementSchema = measurementModule.measurementSchema;
export const measurementItemSchema = measurementModule.measurementItemSchema;
export const measurementItemsSchema = measurementModule.measurementItemsSchema;
export const measurementEvidenceSchema = measurementModule.measurementEvidenceSchema;
export const evidenceEntrySchema = measurementModule.evidenceEntrySchema;
export const evaluationFeedbackSchema = measurementModule.evaluationFeedbackSchema;
export const metricDefinitionSchema = measurementModule.metricDefinitionSchema;
export const metricSchema = measurementModule.metricSchema;
export const typedArtifact = measurementModule.typedArtifact;

export const digest = jsonModule.digest;
export const canonical = jsonModule.canonical;
