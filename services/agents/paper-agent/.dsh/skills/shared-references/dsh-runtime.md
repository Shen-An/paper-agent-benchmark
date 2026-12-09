# DSH research tools and paths

DSH returns a resource base directory when the `skill` tool loads an entry.
The examples use `SKILL_DIR` for that absolute directory and
`ARIS_RESOURCES` for the sibling `shared-references` directory. Bind both
using the loaded location, including when the task runs outside the checkout.

```bash
# Bind SKILL_DIR to the base directory returned by DSH for this skill.
ARIS_RESOURCES="$(cd -- "$SKILL_DIR/../shared-references" && pwd)"
```

Skill-local scripts and templates live under `$SKILL_DIR`. Shared tools
and templates live in `$ARIS_RESOURCES/tools` and `$ARIS_RESOURCES/templates`.
Substitute actual values in command examples. Use the local Python interpreter
or the appropriate shell. Keep execution state, inputs and outputs inside the
authorized working area, with temporary files isolated by task. To invoke a
related Skill, load the existing name with DSH's `skill` tool and carry the
documented arguments in the task context.

## Review and other tools

Names such as `mcp__codex__codex` refer to the corresponding configured DSH
server and tool. Check the tool inventory and schema. A fresh reviewer receives
the approved primary artifacts, issue prompt and binding coordinates. Use
the actual returned identity and completion. Reuse the selected backend's
continuation handle. When a required route is unavailable, retain the
prepared artifacts and any unverified status. An executor's own review can
provide advisory findings. An authorized read-only worker can receive its
own frozen input and budget. Otherwise process the shards sequentially.

## Reviewer connectors

The Bundle supplies the upstream `llm-chat` and `minimax-chat` stdio
connectors. Install the matching `requirements.txt` in the Python
environment selected for that connector. Register the desired connector
in the workspace's DSH MCP settings. For `llm-chat`:

```yaml
llm-chat:
  transport: stdio
  command: /path/to/reviewer-environment/python
  args: [/installed/paper-instructions/skills/shared-references/mcp-servers/llm-chat/server.py]
  cwd: /path/to/approved-review-packet
  env:
    LLM_BASE_URL: https://approved-provider.example/v1
    LLM_MODEL: selected-model-id
    LLM_API_KEY: '${credential:LLM_API_KEY}'
    LLM_REVIEW_FALLBACK_ENABLED: 'true'
```

Use this entry in the DSH MCP manager's `servers` mapping or in Settings.
Store the secret with the profile's credentials provider. Use the selected
endpoint and model. `LLM_REVIEW_FALLBACK_ENABLED` exposes the verdict-bearing
`review` and `review_reply` tools. Enable it when the workspace uses that
review route. Keep `cwd` restricted to the approved review packet when the
tool reads supplied files. For MiniMax use the `minimax-chat` directory,
`MINIMAX_API_KEY`, `MINIMAX_MODEL`, and the approved `MINIMAX_BASE_URL`.
Profile enablement and provider connectivity belong to the execution
environment.

## Local and remote programs

Bash examples for SSH, queues and Overleaf run where those programs
are available. Use the equivalent PowerShell or Windows CLI for local paths.
Use the selected remote environment for Linux-specific helpers. Sync the
explicitly needed inputs, validate SSH host identity and keep credentials in
their configured store. For literature, use [the Wiki guide](wiki-helper-resolution.md).
