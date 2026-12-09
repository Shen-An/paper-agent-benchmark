---
name: comm-lit-review
description: Structured communications and networking literature review over the bound OKF Wiki and authorized attachments, with precise experiment and venue comparisons.
---

# Comm Lit Review Claude Single

Research topic: $ARGUMENTS

## Purpose

Use this skill for communications-domain literature review when the topic is about:

- wireless communications
- cellular systems, `4G/5G/6G`, `NR`, `NTN`
- satellite, `LEO`, `GEO`, integrated space-air-ground systems
- Wi-Fi, WLAN, mesh, ad hoc, sidelink, V2X
- routing, scheduling, resource allocation, beamforming
- rate adaptation, link adaptation, `ACM`, `HARQ`, `CSI` feedback
- transport protocols and congestion control in communication networks
- cross-layer optimization for communication systems

If the center of gravity is generic ML architecture research, pure control theory without communications literature, or software/API documentation rather than papers, fall back to a general literature skill.

## Constants

- **PAPER_LIBRARY**: Check local PDFs in this order:
  1. `papers/` in the current project
  2. `literature/` in the current project
  3. Custom path specified by the user in `AGENTS.md` under `## Paper Library`
- **MAX_LOCAL_PAPERS = 20**: Maximum number of local PDFs to scan. If there are more, prioritize by filename and first-page relevance.

## Source Selection

See [Use the bound OKF Wiki](../shared-references/wiki-helper-resolution.md).
Default to `wiki, attachments` and accept these values in `— sources:`. Walk
the relevant direction/paper indexes and related local notes before looking for
closer matches within the corpus. Keep previously supplied PDFs and citation
metadata when the user authorizes them. Record the chosen revision and the
limits of coverage for communications or networking topics.

## Venue Priority

Within each database tier, search venue tiers in this order.

### Tier A

Journals:

- `IEEE Journal on Selected Areas in Communications (JSAC)`
- `IEEE/ACM Transactions on Networking (ToN)`
- `IEEE Transactions on Wireless Communications (TWC)`
- `IEEE Transactions on Communications (TCOM)`

Conferences:

- `ACM SIGCOMM`
- `USENIX NSDI`
- `ACM MobiCom`
- `ACM CoNEXT`
- `IEEE INFOCOM`

### Tier B

Journals:

- `IEEE Transactions on Vehicular Technology (TVT)`
- `IEEE Wireless Communications Letters (WCL)`
- `IEEE Communications Letters`
- `Computer Networks`
- `Computer Communications`
- `Ad Hoc Networks`
- `Physical Communication`

Conferences:

- `IEEE ICC`
- `IEEE GLOBECOM`
- `IEEE WCNC`
- `IEEE PIMRC`
- `ACM MobiHoc`

### Tier C

- other relevant IEEE journals and transactions
- other relevant Elsevier journals
- other clearly relevant ACM conferences and workshops
- topic-specific satellite, optical, vehicular, IoT, aerial, or edge communications venues

Usage rules:

- start from Tier A
- widen to Tier B if needed
- widen to Tier C if still sparse
- only then broaden to full web search
- by default this is a soft priority, not a hard whitelist
- if the user says `only top venues`, `top journals only`, or `top conferences only`, treat Tier A as a hard filter

## Workflow

### Step 0: Build candidate list

Use [research-lit](../research-lit/SKILL.md)'s source and coverage passes.
Group papers by the communications scenario, channel or system model, metric,
and what is actually optimized. Search by acronym and expanded method name as
well as title. Use the venue preference below when multiple versions are
already in the corpus, and keep peer-reviewed and preprint versions labeled.

### Step 1: Read primary evidence

Read the paper digest and use the methods and experiments sections to check
assumptions, baselines and metrics. Find the specification or standards section
in authorized supporting material if an assumption depends on a standard.
Mark a paper as unprocessed if its content is unavailable; reserve unsupported
claims for the report's explicit evidence gaps.

### Step 2: Extract Paper-Level Facts

For each relevant paper, capture:

- Title
- Authors
- Year
- Venue
- Layer or system scope
- Scenario and assumptions
- Core method
- Main result or claim
- Limitation
- Relevance to the user's topic
- Source URL
- Source origin: `zotero`, `obsidian`, `local`, `ieee`, `sciencedirect`, `acm`, or `web`

Favor concrete numbers, assumptions, and problem definitions over generic paraphrases.

Do not collapse transport-layer rate control and PHY/MAC rate adaptation into one bucket without saying so explicitly.

## Synthesis Rules

Group papers by technical axis rather than by search order. Common groupings:

- `PHY/MAC` adaptation
- transport and congestion control
- `NTN` and satellite resource management
- cross-layer or learning-based control
- measurement and empirical studies

When useful, explicitly separate:

- foundational vs recent work
- formal publications vs preprints
- top-tier vs lower-tier venues
- single-link vs multi-user formulations
- simulation-only vs deployment-backed work
- user-owned sources vs newly surfaced external papers

If evidence is weak, say so instead of smoothing it over.

## Output

Use a literature table with these columns:

| Paper | Venue | Year | Layer | Scenario | Method | Key Result | Limitation | Relevance | Source |
|---|---|---:|---|---|---|---|---|---|---|

`Source` should indicate where the paper came from first:

- `zotero`
- `obsidian`
- `local`
- `ieee`
- `sciencedirect`
- `acm`
- `web`

After the table, summarize in this order:

1. what the field is mostly trying to solve
2. how papers cluster into `2-4` approaches
3. what the user already had vs what was newly surfaced
4. where the evidence is strong vs weak
5. what research gap remains

End with `Practical Takeaway`:

- dominant current approach
- likely saturated direction
- promising open direction

## Key Rules

- Report corpus or attachment availability and continue with the evidence that can be read.
- Prefer user-owned sources first when available, but do not let them replace external validation.
- Prefer primary formal sources over summaries or tertiary commentary.
- Prefer the most authoritative archived version for each of these venues; identify the available corpus coverage.
- Search venue tiers from top to broad within each database tier.
- Treat venue tiers as soft ranking by default and hard constraint only when the user explicitly asks for top-only search.
- Do not pretend a preprint is peer reviewed.
- If the topic spans multiple layers, say that the literature itself is split across layers.
