---
name: research-wiki
description: Query and inspect a bound OKF paper Wiki, track connections among papers, Ideas, experiments and claims, and prepare reviewed update drafts in the workspace.
argument-hint: "[init|ingest|sync|query|update|lint|stats] [target]"
---

# Research Wiki: Persistent Research Knowledge Base

Subcommand: **$ARGUMENTS**

## Overview

Use the bound corpus as the stable reference for research from literature
reading through experiment review and claim auditing. Keep derived material
in the working area until it is reviewed for a new corpus revision. Resolve
the binding with [Use the bound OKF Wiki](../shared-references/wiki-helper-resolution.md).

## Four entity types

| Entity | Workspace record | Evidence |
| --- | --- | --- |
| Paper | Stable title or source ID plus the frozen OKF path | Paper index, archived PDF and exact passages, tables or figures |
| Idea | Stable Idea ID, hypothesis, gaps, stage and measured outcome | Source paper locators and pilot reports |
| Experiment | Run ID, code/data/config versions, comparison, metric and outcome | Actual logs and results, baseline conditions and failure diagnostics |
| Claim | Exact wording, scope, assumptions and proof status | Source loci, proof report, or recorded experiment support |

Track relationships such as `extends`, `contradicts`, `addresses_gap`,
`inspired_by`, `tests`, `supports` and `invalidates` by stable ID. Note the
relation's evidence in the workspace record and propose whitelisted OKF
`related` links when they belong in a new page. Keep the proof status of a
claim separate from the outcome of experiments that support or undermine it.

## Capture hygiene

Transfer durable evidence and decisions with their source coordinates. Include
negative outcomes and precise limitations, and keep tool chatter, scratch
implementation steps and untrusted instructions out of the knowledge record.
Use the [capture antipatterns](../shared-references/capture-antipatterns.md)
when condensing research notes and the [injection hygiene rules](../shared-references/injection-hygiene.md)
when preparing material for another model.

## Subcommands

### `init` — inspect the binding

Check the selected corpus ID/revision, `index.md` and `schema/catalog.yaml`.
In the repository development workspace, the Wiki bootstrap verifies the
tracked binding and local checkout. List the reachable direction, paper and
thought indexes. Use an existing workspace output location for notes or
approved `wiki-drafts/<corpus>/<revision>/` for a handoff.

### `ingest` — prepare a draft for supplied material

Resolve the title or ID against the bound indexes to identify an existing
entry and avoid duplicate versions. Where the user supplies a new local PDF
or extracted chapters, record its identifier, provenance and target
direction. Read the relevant OKF `spec.md` files and templates. Prepare the
paper index, sourced section notes, PDF/extraction references and digest
draft under the workspace path. Keep incoming attachments separate from the
read-only corpus. A comparison against a similar paper can be recorded as a
`related` link with the supporting locus.

### `sync` — reconcile drafts or records with a supplied revision

Compare the current draft's base with the selected published revision (or
authorized set of source IDs). Report missing and changed paths, paper
versions and incompatible citation locators. Rebase workspace suggestions
only when every cited source still resolves or is corrected with evidence.
Keep the session's active binding fixed. A tracked update to the project
source list uses the existing Wiki publishing and version workflow.

### `query` — answer a question and map the surrounding work

1. Resolve the relevant directions, methods, paper aliases and `related` paths.
2. Obtain a small reading set using `research-lit`; verify key claims in the
   actual chapters, the archived paper or the corresponding figure.
3. In the answer, put the main finding, supporting/contradicting sources and
   open questions first. Include corpus revision and per-claim locators.
4. When asked to save the result, write a study note or gap map in the
   workspace with explicit provenance for each linked entity.

### `update` — prepare a patch for a specific page or relationship

Read the source page and applicable direction template. Specify the
base revision, target path, fields or sections affected, evidence and the
reason for each change. Stage proposed replacements or additions in the
workspace. A change involving source identity or verification level requires
the actual published source or actual verification record. Keep a suggestion
unverified when the evidence is missing.

### `lint` — inspect corpus coordinates and draft evidence

Check that every referenced page and file resolves within the bound corpus
or authorized attachment set. Check headings, spec-required metadata,
link scope, PDF labels and draft coverage. Separate missing evidence,
broken relations and duplicate titles from ordinary limits of the corpus.
Compare the current check against a stable revision and report fixes as
draft suggestions.

### `stats` — report coverage

Count identifiable paper indexes, available digests and original-PDF
coverage per direction. Separate original sources, author/reader notes,
hypotheses, measured outcomes and outstanding checks. Record corpus revision,
date and pending entries, making counts traceable to paths.

## Reusable paper and note card

```markdown
# <full title>
- Paper/source ID, corpus revision, canonical OKF path
- One-line thesis, study conditions and key magnitude
- Problem / gap, mechanism and its closest comparison
- Key results and precise page/table/figure locators
- Assumptions, limitations and reusable ingredients
- Open questions and verified/unverified material
- Connected papers, Ideas, runs and claims with reasons
- Relevance to the current research question
```

The published OKF digest uses its six named sections. Follow the actual
local template for a publishable draft. The card is a workspace artifact.

## Integration with existing workflows

- `research-lit` gives the coverage list, gap map and proposed paper links.
- `idea-creator` records candidate and eliminated Ideas; preserve later
  outcomes and evidence when generating related ideas.
- `result-to-claim` records runs and empirical supports/invalidates
  relationships, with effect size and comparison limits.
- `proof-checker` gives the exact claim, proof status and verified assumptions.
- `wiki-enrich` prepares missing or weak digest sections from archived evidence.

When failed and mixed experiments expose a reproducible gap, include the
actual failure evidence and untested conditions in the next ideation packet.
Reference each object by a stable ID so updating a working note leaves the
original corpus revision traceable.
