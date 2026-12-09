---
name: research-lit
description: Survey the bound OKF paper corpus and authorized local attachments. Return a reproducible literature landscape with source coverage, method/result evidence, and open gaps.
argument-hint: "[topic or paper identifier] [— sources: wiki, attachments]"
---

# Research Literature Review

Research topic: $ARGUMENTS

## Constants

- **SOURCES = wiki, attachments** — query the bound OKF snapshot and user-approved
  local inputs. An explicit `— sources: wiki` or `— sources: attachments`
  narrows the coverage. Record the choice in the report and pass it to children.
- **MAX_LOCAL_PAPERS = 20** — prioritize the most relevant permitted attachments
  if more are available. Retain remaining IDs as unprocessed rather than
  treating them as irrelevant.
- **COMPOSED** — optionally write into the caller's canonical report per the
  [Output Composition Protocol](../shared-references/output-composition.md).

## Workflow

### Step 0: Ground the query

Resolve the binding using [Use the bound OKF Wiki](../shared-references/wiki-helper-resolution.md).
Name the research problem, synonyms and acronyms, closely related tasks,
comparison conditions and what would count as a matching study. Begin with
direction and paper indexes, including relevant `related` paths and
`thoughts/` leads. When there are approved attachments, include their
inventory and provenance in the same evidence plan.

### Step 1: Search and merge local evidence

- Try query variants by title or paper identifier, method mechanism, task and
  benchmark. Read the first relevant digest and nearest neighboring entries.
  Broaden within the available directions when a term alone has no matches.
- Keep a source table with query, selected index/path, matches and coverage
  gaps. Distinguish source-paper records from project notes and capture what
  each note points to. For title/venue/author ambiguity, recheck the archived
  PDF or its source metadata.
- Rank by problem and evaluation match, then reading value. Deduplicate by
  known DOI or paper identity with version preserved. Keep negative and
  contradictory results when they test the same assumption.

### Step 1.5: Verify candidates against the frozen sources

Write a coverage list in `.aris/verify-papers/verified_papers.json` with
`paper_id`, `title`, `source`, `revision`, `local_pdf_path`,
`local_note_paths` and `verification_status` for each candidate. Use
`verified` for an identity you could resolve to the archived index and source
or a validated attachment, `unverified` with a reason where it could not be
resolved, and `error` for malformed input. An identity may be verified with
some of its claims still unverified. Reserve `verify_pending` for a specific
pending check and report its reason. Retain every candidate in the coverage
list and keep its recorded OKF verification level distinct from this run's
identity check. Avoid creating records from bibliography fields the run did
not see.

### Step 1.6: Freeze Leaf-Readable Evidence (mandatory before dispatch)

The parent still owns the retrieval context and all writes. Before Step 2, it
must create one read-only file per shard under
`.aris/verify-papers/research-lit-evidence/`. Each file contains only that
shard's assigned papers and records `paper_id`, `title`,
`verification_status`, `abstract`, `source_excerpt`, `local_pdf_path`,
`local_note_paths`, and `evidence_status`.

Populate these fields from the bound OKF revision or authorized attachments, with the chapter/page locator and verification level. Identity fields or remote URLs
alone are not sufficient for a `Read`/`Grep`/`Glob`-only leaf. Pass the shard's
absolute evidence-file path and assigned IDs in the leaf prompt; the leaf may
extract only claims supported by that file.

If a paper has no abstract, source excerpt, readable local PDF, or readable
local note, record `evidence_status: UNPROCESSABLE_NO_LOCAL_EVIDENCE`. Do not
dispatch it as completed work and do not infer method or results from its title.
The parent may use the one allowed sequential fallback to gather/process local
evidence; otherwise keep the paper explicitly uncovered and `UNPROCESSED` in
the coverage receipt.

### Step 2: Analyze Each Paper

> **Bounded fan-out (Tier-aware).** Per-paper extraction is breadth-bound, but
> never create one worker per paper. Freeze every canonical paper ID from Step
> 1.5, sort the IDs, and partition them deterministically into no more than
> `max_shards: 8` non-overlapping batches. Run waves of at most
> `max_concurrency: 4`, with `max_turns: 8` per leaf.
>
> - **Tier 1** (Workflow): explicitly select `aris-fanout-leaf` for each batch.
> - **Tier 2** (Agent): call only `an authorized read-only worker`; never substitute an
>   unrestricted worker.
> - **Tier 3**: process the same frozen batches sequentially. If a leaf fails,
>   returns malformed output, or times out, give that batch at most one
>   executor-side **sequential fallback** and never launch a replacement Agent.
>
> Each leaf returns the extraction envelope from
> [`shared-references/fan-out-pattern.md`](../shared-references/fan-out-pattern.md):
> `{shard_id, assigned_unit_ids, covered_unit_ids, status, entries, errors}`.
> Every entry keeps the canonical arXiv ID / DOI / title hash as `dedup_key` and
> reports `problem`, `method`, `results`, `relevance`, `source`, and
> `verification_status` verbatim. The leaf prompt repeats the no-delegation,
> read-only, no-verdict, and assigned-ID boundaries because workers do not
> inherit this skill body.
>
> **Coverage receipt:** after the one allowed sequential fallback, reconcile
> `covered_unit_ids` against the frozen paper-ID set and record planned,
> completed, failed, and uncovered IDs plus `coverage_complete`. Any unresolved
> paper remains explicitly `UNPROCESSED`; absence must never be interpreted as
> irrelevance or silently removed from the analyzed set.
>
> The "jury" here is **not a model** — it is the deterministic
> local source identity check from Step 1.5. That gate verifies identity;
> the coverage receipt separately verifies extraction completeness. Neither
> leaf workers nor synthesis may reinterpret a missing extraction as an
> admission decision.

For **every** paper in `.aris/verify-papers/verified_papers.json`
(verified, unverified, `verify_pending`, and `error` alike — see
Retention rule above), extract:
- **Problem**: What gap does it address?
- **Method**: Core technical contribution (1-2 sentences)
- **Results**: Key numbers/claims
- **Relevance**: How does it relate to our work?
- **Source**: Corpus and revision with an index, chapter, PDF page, table or attachment locator.
- **Verification status**: `verified`, `unverified`, `verify_pending` or `error` and the reason.
- **Comparability**: Record task, dataset, split, metric units, budget, baseline
  and model set where they affect an outcome. Give side-by-side values only
  with their conditions.

  Show every status in the table, including sources left unprocessed.

### Step 3: Synthesize
- Group papers by approach/theme
- Identify consensus vs disagreements in the field
- Find gaps that our work could fill
- If authorized `thoughts/` notes exist, cite them separately from the original results

### Step 4: Output
Present as a structured literature table:

```
| Paper | Venue | Method | Key Result | Relevance to Us | Source |
|-------|-------|--------|------------|-----------------|--------|
```

Plus a narrative summary of the landscape (3-5 paragraphs).

When the archived source contains full metadata, include a verified `references.bib` snippet for paper writing. Use `citation-crosscheck` for independent bibliography field checking.

### Step 5: Save (if requested)

Save the comparison table, corpus revision, query/coverage log and citation
locators in the working area. Reuse archived paper paths rather than downloading
additional copies. In composed mode, fold the synthesis into the canonical report.

### Step 6: Update research notes

Collect the most relevant papers and useful relationships as a workspace
reading card, gap map or proposal for a reviewed OKF update. Each draft records
the source's identity and revision, relevant evidence, links, confidence and
unknowns. See [research-wiki](../research-wiki/SKILL.md) for this handoff.

## Key Rules
- Always include paper citations (authors, year, venue)
- Distinguish between peer-reviewed and preprints
- Be honest about limitations of each paper
- Note if a paper directly competes with or supports our approach
