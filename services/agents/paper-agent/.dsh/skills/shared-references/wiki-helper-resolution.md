# Use the bound OKF Wiki

The paper Agent's input is a single bound corpus ID, revision, and OKF content
root from the workspace. In this repository's development workspace, look up
the entry in `vendor/transferattack-wiki.lock.json`. The current corpus starts at
`vendor/transferattack-wiki/wiki/index.md`. The repository verifier
(`node vendor/verify-transferattack-wiki.mjs`) checks the revision and root files. At runtime,
use the workspace's binding. Every source bundle, reviewer dossier, and final
report records the actual corpus ID and revision used.

## Resolve a paper, then resolve the evidence for the question

1. Open the root `index.md` and use `schema/catalog.yaml` and direction indexes
   to map the topic. Each direction has `papers/index.md` and `thoughts/index.md`.
   Search exact titles, acronyms, concept aliases, and the method or condition
   of interest. Scan the selected direction indexes rather than searching
   outside the binding for papers.
2. Follow the paper index and read `digest.md` to locate the setting, mechanism,
   table, limitation, or pending check. For a claim or number, open the
   relevant chapter and locate its `pdf-extraction` block, `extraction.json`,
   `paper.pdf` or `assets/index.md`. Use the actual PDF page, numbered equation,
   figure or table as a locator. Distinguish the author's finding, a reader's
   thought, and a hypothesis under test.
3. Resolve `related` paths beginning in `/` against the OKF content root and
   other paths against the page directory. Follow links only within the
   binding and authorized materials. Retain the `verified` author, date and
   level if present. A matching title or quote from a digest alone establishes
   discovery, not independent verification of a substantive claim.
4. Authorized attachments can supplement the binding. Record their versions
   and provenance separately. When an identifier or DOI does not resolve to
   usable evidence in the chosen sources, preserve the missing method, table
   or metadata in the coverage report. `citation-crosscheck` can verify
   fields for an already identified citation through configured public
   bibliographic sources.

```bash
# Set WIKI_ROOT to the resolved OKF content root for this workspace.
rg --files "$WIKI_ROOT" -g 'index.md' -g 'digest.md'
rg -il --glob 'digest.md' --glob 'index.md' -e '<name or method>' "$WIKI_ROOT"
```

## Freeze and pass on sources

Assign the paper a stable ID from its archived identifier, DOI, or OKF
paper path. A review packet includes the frozen revision, paper ID, exact
path and excerpt or readable attachment, and any unresolved evidence.
Keep published and preprint versions distinct when methods or results differ.
For each comparison carry the evaluation setup and metric with the result.

## Prepare Wiki updates in the workspace

Use the corpus's `spec.md` and `template/index.md`, plus the chosen
direction's inherited specs. Keep suggestions, derived claims, links and draft
pages in the working area, for example `wiki-drafts/<corpus>/<revision>/`.
Use a manifest of the original relative paths, copied or proposed files,
source locators, verification status and reason for the edit. Preserve raw
extractions and attachment references. The existing corpus review/ingest
process publishes a new revision. An experiment's result and ARSI WikiSkill
Memory are separately traceable work products.
