#!/usr/bin/env node
/**
 * Converts docs/bench/*.jsonl datasets into platform BenchmarkCase payloads
 * compatible with POST /api/v1/admin/benchmark-cases and RuleBasedEvaluator (rules-v1).
 *
 * Platform architecture rules enforced:
 *  - DEC-04: zero LLM Judge calls in formal scoring. Purely deterministic gate
 *    clauses are converted into structured expectation rules; judgeRubric or
 *    semantic clauses set requiresHumanReview=true and keep rubric text for humans.
 *  - Read-only corpus mount: leading "wiki/" is stripped so paths are relative
 *    to /workspace/wiki/read.
 *
 * Usage:
 *   node deploy/scripts/convert-bench-jsonl.mjs <input.jsonl> [--output <out.json>] [--summary]
 */
import fs from 'node:fs';
import path from 'node:path';

function normalizeCorpusPath(raw) {
  if (typeof raw !== 'string') return '';
  let p = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (p.startsWith('wiki/')) p = p.slice('wiki/'.length);
  return p;
}

function mapKind(row) {
  const suite = String(row.suite || '').toUpperCase();
  if (suite === 'C') return 'CITATION_CHECK';
  if (suite === 'W') return 'TASK';
  return 'QA';
}

function resolveRef(val, row) {
  if (typeof val === 'string' && val.startsWith('$')) {
    const key = val.slice(1);
    return row[key];
  }
  return val;
}

function buildExpectation(row) {
  const exp = {};
  const requiredKeywords = new Set();
  const requiredCitations = new Set();
  const requiredCorpusPaths = new Set();
  const forbiddenKeywords = new Set();
  const gateCompat = {};

  const anchors = row.retrievalAnchors && typeof row.retrievalAnchors === 'object' ? row.retrievalAnchors : {};
  if (Array.isArray(anchors.paths)) {
    for (const p of anchors.paths) {
      const norm = normalizeCorpusPath(p);
      // Only concrete files belong in requiredCorpusPaths (directories end with '/').
      if (norm && !norm.endsWith('/') && !norm.includes('..')) {
        requiredCorpusPaths.add(norm);
      }
    }
  }
  if (Array.isArray(anchors.keywords)) {
    for (const kw of anchors.keywords) {
      if (typeof kw === 'string' && kw.trim()) requiredKeywords.add(kw.trim());
    }
  }

  const gates = Array.isArray(row.gate) ? row.gate : [];
  for (const g of gates) {
    if (!g || typeof g !== 'object') continue;
    const type = String(g.type || '').trim();
    const args = g.args && typeof g.args === 'object' ? g.args : {};
    switch (type) {
      case 'locator_exists':
        if (typeof args.locator === 'string' && args.locator.trim()) {
          requiredCitations.add(args.locator.trim());
        }
        break;
      case 'entity_exists': {
        const entities = resolveRef(args.entities, row);
        if (Array.isArray(entities)) {
          for (const e of entities) {
            if (typeof e === 'string' && e.trim()) requiredKeywords.add(e.trim());
          }
        }
        break;
      }
      case 'sections_required': {
        const sections = resolveRef(args.sections, row);
        if (Array.isArray(sections)) {
          for (const s of sections) {
            if (typeof s === 'string' && s.trim()) requiredKeywords.add(s.trim());
          }
        }
        break;
      }
      case 'forbidden_names': {
        const names = resolveRef(args.names, row);
        if (Array.isArray(names) && names.length > 0) {
          gateCompat.forbidden_names = names.filter((n) => typeof n === 'string' && n.trim());
        }
        break;
      }
      case 'bib_entry_exists': {
        const keys = resolveRef(args.keys || args.entries, row);
        if (Array.isArray(keys) && keys.length > 0) {
          gateCompat.bib_entry_exists = keys.filter((k) => typeof k === 'string' && k.trim());
        }
        break;
      }
      case 'number_fidelity': {
        const nums = resolveRef(args.numbers, row);
        if (Array.isArray(nums) && nums.length > 0) {
          gateCompat.number_fidelity = nums;
        }
        break;
      }
      case 'cost_arithmetic':
        if (args.items && args.expectedTotal !== undefined) {
          gateCompat.cost_arithmetic = { items: args.items, expectedTotal: args.expectedTotal };
        } else {
          // Qualitative table without machine totals goes to human review per DEC-04.
          exp.requiresHumanReview = true;
        }
        break;
      case 'abstain_allowed':
      case 'evidence_anchored':
      case 'llm_judge':
        exp.requiresHumanReview = true;
        break;
      default:
        // Unrecognized gate clause stays documented for human review.
        exp.requiresHumanReview = true;
        break;
    }
  }

  if (Array.isArray(row.forbiddenNames) && row.forbiddenNames.length > 0 && !gateCompat.forbidden_names) {
    gateCompat.forbidden_names = row.forbiddenNames.filter((n) => typeof n === 'string' && n.trim());
  }
  if (row.expectedVerdict === 'abstain' || row.expectedVerdict === 'insufficient_evidence') {
    exp.refusalExpected = true;
  }
  if (Array.isArray(row.judgeRubric) && row.judgeRubric.length > 0) {
    exp.requiresHumanReview = true;
  }

  if (requiredKeywords.size > 0) exp.requiredKeywords = [...requiredKeywords];
  if (requiredCitations.size > 0) exp.requiredCitations = [...requiredCitations];
  if (requiredCorpusPaths.size > 0) exp.requiredCorpusPaths = [...requiredCorpusPaths];
  if (forbiddenKeywords.size > 0) exp.forbiddenKeywords = [...forbiddenKeywords];
  if (Object.keys(gateCompat).length > 0) exp.gate = gateCompat;
  return exp;
}

export function convertBenchRecord(row) {
  if (!row || typeof row !== 'object' || !row.caseId || !row.prompt) {
    throw new Error('Invalid bench record: caseId and prompt are required');
  }
  const corpus = row.corpus && typeof row.corpus === 'object' ? row.corpus : {};
  const corpusRevisionId = corpus.knowledgeBaseId && corpus.revision
    ? `${corpus.knowledgeBaseId}@${corpus.revision}`
    : 'transferattack-wiki@unknown';
  const rubricParts = [];
  if (Array.isArray(row.judgeRubric) && row.judgeRubric.length > 0) {
    rubricParts.push(`人工复核维度（DEC-04 不启用 LLM 判分）：${row.judgeRubric.join(', ')}`);
  }
  if (Array.isArray(row.expectedPoints) && row.expectedPoints.length > 0) {
    rubricParts.push(`参考要点：\n- ${row.expectedPoints.join('\n- ')}`);
  }
  const sourceIds = [];
  if (Array.isArray(row.retrievalAnchors?.paths)) {
    for (const p of row.retrievalAnchors.paths) {
      const norm = normalizeCorpusPath(p);
      if (norm) sourceIds.push(norm);
    }
  }
  return {
    caseKey: String(row.caseId),
    version: 'v1',
    title: String(row.title || row.caseId),
    kind: mapKind(row),
    corpusRevisionId,
    sourceIds,
    input: String(row.prompt),
    expectation: buildExpectation(row),
    rubric: rubricParts.join('\n\n'),
  };
}

function main() {
  const args = process.argv.slice(2);
  const inputPath = args.find((a) => !a.startsWith('--'));
  if (!inputPath) {
    console.error('Usage: node deploy/scripts/convert-bench-jsonl.mjs <input.jsonl> [--output <out.json>] [--summary]');
    process.exit(2);
  }
  const outIdx = args.indexOf('--output');
  const outputPath = outIdx >= 0 ? args[outIdx + 1] : null;
  const summaryOnly = args.includes('--summary');

  const lines = fs.readFileSync(path.resolve(inputPath), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const converted = lines.map((line, i) => {
    try {
      return convertBenchRecord(JSON.parse(line));
    } catch (err) {
      throw new Error(`Line ${i + 1}: ${err.message}`);
    }
  });

  if (summaryOnly) {
    const byKind = {};
    let needsReview = 0;
    let withGate = 0;
    for (const c of converted) {
      byKind[c.kind] = (byKind[c.kind] || 0) + 1;
      if (c.expectation.requiresHumanReview) needsReview++;
      if (c.expectation.gate) withGate++;
    }
    console.log(JSON.stringify({ input: inputPath, count: converted.length, byKind, needsReview, withGate }, null, 2));
    return;
  }

  const json = JSON.stringify({ items: converted }, null, 2) + '\n';
  if (outputPath) {
    fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outputPath), json, 'utf8');
  } else {
    process.stdout.write(json);
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')))) {
  main();
}
