---
name: wiki-enrich
description: Fill TODOs and evidence gaps in a bound OKF paper's digest, authoring a traceable workspace draft from sections, figures and the original PDF.
argument-hint: "[paper-slug|missing|all] [--force] [--max N]"
---

# Wiki Enrich: Fill Paper TODO Sections

Target: **$ARGUMENTS**

## Why this skill exists

Paper reading is reusable when the digest says what was measured and under
which conditions. Use this skill to fill empty or pending sections with
traceable evidence, and preserve uncertainty for damaged extractions,
ambiguous measurements or missing figures.

## Constants

- **TARGET_DEFAULT = `missing`** — process digests with a missing required
  heading, empty slot or explicit pending check. `all` inspects all papers.
- **MAX_PAPERS = 20** — cap candidates per invocation unless overridden.
- **FORCE = false** — normally fill unresolved slots only. With `--force`,
  rework all fillable digest content in the draft while preserving originals.
- **SOURCE** — the bound OKF snapshot and authorized attachments. Use the
  [Wiki evidence guide](../shared-references/wiki-helper-resolution.md).

## Workflow

### Phase 1: Parse target and discover candidates

Resolve the binding. From `schema/catalog.yaml` and the appropriate
direction index, read `papers/index.md`, the selected paper indices, and
their `digest.md`. Record why each candidate was selected and preserve the
revision. If no item needs enrichment, report that and end. Prioritize the
specified target or unresolved source questions when the batch cap applies.

### Phase 2: For each paper, read, check and draft

**Step 2.1 — Read the page and relevant context.** Record the paper identity,
revision, source PDF locator and existing verification records. Open the
paper-specific and inherited `spec.md` files before using a template.
Use `RESEARCH_BRIEF.md` or authorized research notes for the project's
relevance assessment.

**Step 2.2 — Identify sections that need evidence.** Look for absent or empty
`一句话`, `设定`, `方法`, `结果`, `局限` or `待核` slots. Include a resolved
check only when the underlying evidence can be cited. A chapter, attachment
or metadata problem may merit a distinct draft in addition to the digest.

**Step 2.3 — Read the source.** For a method, consult `method.md` and the
`pdf-extraction` block. For results, check `experiment.md`, `extraction.json`,
`paper.pdf` and the referenced asset or table. If one representation is
unreadable, try the other archived representations. Describe what is still
missing and carry uncertain statements into `待核`. Retain the actual
`verified` reviewer, date and level without inferring approval.

**Step 2.4 — Assemble evidence for each section.** The following reading
table guides the synthesis. Map it to the local digest's six headings and
keep Idea- and project-specific notes in the workspace.

| Section | Length | Style | What to extract |
|---------|--------|-------|-----------------|
| One-line thesis | 1 sentence, ≤25 words | Declarative | The paper's core contribution in one sentence — what they built / proved / improved |
| Problem / Gap | 1-2 sentences | Declarative | What problem the field had, why prior work fell short |
| Method | 2-4 sentences | Technical, name the technique | Core mechanism — algorithm name + key idea + how it differs from baselines |
| Key Results | 1-3 bullets OR 2-3 sentences | Quantitative | Headline numbers from the checked source, with table or PDF locator (X% improvement, Yx speedup, etc.). Keep units verbatim. |
| Assumptions | 1-3 bullets | Declarative | What the paper takes for granted (workload type, hardware, model class, distribution shape) |
| Limitations / Failure Modes | 1-3 bullets | Honest | What the paper explicitly admits OR what's structurally absent (e.g. "no multi-node evaluation", "assumes uniform request length") |
| Reusable Ingredients | 1-3 bullets | Concrete | Techniques / datasets / insights from this paper that could be ported elsewhere. **Highest value for `/idea-creator` — write carefully.** |
| Open Questions | 1-2 bullets | Question form | What the paper does NOT answer but raises |
| Claims | 1 line | Static | If no `claim:` edges in the workspace relationship ledger reference this paper, write the literal italic line: `_No claims tracked yet — populate via /proof-checker._`. Else list claim node IDs. |
| Relevance to This Project | 1-2 sentences | Project-contextual | Use `RESEARCH_BRIEF.md` / `AGENTS.md` / `gap_map.md` to phrase the connection. If no project context, write the literal italic line: `_Project context not yet set — populate RESEARCH_BRIEF.md or gap_map.md to enable this section._` and report. |

**Rules** (Karpathy fidelity):
- **Faithful to source.** If the paper doesn't say it, don't invent it. Prefer `_Not stated in source._` over hallucination.
- **No filler.** "This paper presents an approach to..." — don't write that. Start with the noun.
- **Keep technical terms in English.** vLLM, KV cache, prefill, decode, TTFT, etc. stay verbatim.
- **Quantitative when possible.** If the abstract has numbers, use them; don't paraphrase as "significant".
- **Bilingual support.** If the project's `AGENTS.md` declares a language preference (`language: zh` or `language: bilingual`), match it. Otherwise default to English (or follow `shared-references/output-language.md`).

**Step 2.5 — Write a draft.** Preserve the six heading names exactly.
Copy relevant content to a workspace draft path matching the paper's
corpus-relative filename. Retain the original YAML, attachments and raw
extractions. Put a traceable locator after each result and distinguish
authors' limitations, reader observations and pending checks.

**Step 2.6 — Record the change.** Add the corpus revision, original paths,
sections filled, unchanged open questions and source types used (chapter,
PDF page, asset, or authorized attachment) to the draft manifest.

### Phase 3: Final report

```text
Processed: N
Enriched: X (sections drafted)
Skipped: Y (already covered / evidence unavailable)
Failed: Z (paper and reason)
Source breakdown: chapters / original PDFs / figures / attachments
Draft manifest: <workspace path>
```

Report the exact loci needing human review. Re-ideation uses the new draft
only when the workspace authorizes it as a separate input. Publication
uses the existing corpus review flow.

## Output Protocols

Follow the [Output Language Protocol](../shared-references/output-language.md)
and retain technical terms as used by the paper. The evidence and draft
manifest carry source and verification details.

## Composing with Other Skills

- `research-lit` locates corpus material and reports missing evidence.
- `wiki-enrich` proposes evidence-backed digest updates in the workspace.
- `idea-creator` uses limitations, reusable ingredients and open questions.
- `research-wiki` prepares review-ready corpus updates and tracks relations.
