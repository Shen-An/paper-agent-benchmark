# Session Recovery & State Persistence Guide

[中文版](SESSION_RECOVERY_GUIDE_CN.md) | English

> How to maintain project state across sessions and context compaction in ARIS workflows — the core design is **Pipeline Status in your project AGENTS.md**, with optional Claude Code hooks for automation.

## Resume in a DSH workspace

Use the tracked task and `run_state.py resume` with the current workspace and run ID. Restore the corpus revision and pending experiment IDs and re-run failed or unaccepted stages against their stored artifacts.

## How It All Fits Together

```
┌─────────────────────────────────────────────────────────┐
│                    Pipeline Status                        │
│              (in project AGENTS.md)                       │
│                                                          │
│  The single source of truth for "where am I?"            │
│  Updated by LLM on every state change.                   │
│  Read by LLM (or hooks) on every recovery.               │
└──────────────────────┬──────────────────────────────────┘
                       │
        ┌──────────────┼──────────────┐
        ▼              ▼              ▼
   New Session    Compaction    User says
                                "new session"
        │              │              │
        ▼              ▼              ▼
   Read status    Read status    Save status
   from disk      from disk      then exit
        │              │
        ▼              ▼
   Resume work    Resume work

Optional automation (Claude Code only):
  session-restore.sh → auto-reads status on new session
  context-refresh.sh → periodically re-injects status
  pre-compact-remind.sh → reminds to save before compaction
  progress-remind.sh → nudges to persist results
```

## Adapting for Other Platforms

The Pipeline Status convention works everywhere. Only the automation layer differs:

| Platform | How to automate recovery |
|----------|------------------------|
| **Claude Code** | Hooks (this guide) |
| **Cursor** | `.cursor/rules/session-recovery.mdc` — rule that triggers on `AGENTS.md` and instructs agent to read Pipeline Status first |
| **Trae** | `.trae/rules/` — add session recovery instructions |
| **Codex CLI** | Put state-reading instructions and a pointer to the recovery entrypoint in `AGENTS.md` |
| **OpenClaw** | Include recovery steps in initial agent prompt |

The key insight: **Pipeline Status is the protocol. Hooks are one implementation. The protocol works without the hooks — the hooks just make it reliable.**

## FAQ

**Q: Do I need the hooks?**
A: No. Pipeline Status in AGENTS.md is the core — it works on any platform. Hooks make it automatic on Claude Code but are optional.

**Q: Do I need all 4 hooks?**
A: `session-restore.sh` alone covers 80% of the value. Start there.

**Q: Will hooks slow down my workflow?**
A: No. Each runs in <100ms. Throttling keeps them infrequent.

**Q: I don't use `## Pipeline Status` — will this work?**
A: Hooks look for `## Pipeline Status`. Use a different name? Edit the `sed` pattern. No section found? Hooks silently do nothing.
