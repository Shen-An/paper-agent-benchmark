# Contract: 动态 Target 与候选差异双检（`workers/rsi/target.mjs`）

## 1. `buildTargetSchema(targetScope, baselineTree)`

- 输入：`targetScope = { prompt: boolean, skills: string[] }`；`baselineTree` 为基线 `NormalizedFileMap`（或 `FileTreeArtifact` 解析结果）。
- 输出：可被上游 `parseTarget`（`arsi/contracts` → `dist/src/plugins/shared/file-application/target.js`）解析的 YAML/JSON 对象，以及派生的 `TargetSpec = { allowedPaths, protectedPatterns, maxChangedFiles, maxChangedBytes }`。
- 必填元信息（对齐上游 `parseTarget`，见 research.md C2）：`schemaVersion: 'rsi.target/v1'`、`id: 'target.paper-agent-<experimentId>'`（非空）、`description`（可选顶层说明）。

| 条件 | 精确 `entries[]` 条目 |
| --- | --- |
| `prompt === true` | `{ path: 'plugins/paper-instructions/prompts/paper-behavior.md', kind: 'file', description: '论文 Agent 行为 Prompt', include: ['paper-behavior.md'], changes: ['modify'], content: { encoding: 'utf-8', minBytes: 1, maxBytes: 65536 } }` |
| `skills` 中每个 `s` | `{ path: 'plugins/paper-instructions/skills/<s>/SKILL.md', kind: 'file', description: '论文 Skill <s>', include: ['SKILL.md'], changes: ['modify'], content: { encoding: 'utf-8', minBytes: 1, maxBytes: 65536 } }` |

- 条目按 `path` 字典序排序；若 `s` 对应路径不在 `baselineTree` 中，生成阶段直接报错并指出缺失路径。
- `protected` 固定：`bundle.yaml`、`agent.yaml`、`dependencies.lock`、`**/AGENTS.md`、`**/package.json`、`**/index.js`、`**/cordis.patch.yml`、`**/.env`、`**/.env.*`（与 `entries` 无交集）。
- `constraints`：`maxChangedFiles` 默认 `4`（可配置 `1..4`，且 `min(配置值, entries.length)`、至少 `1`）；`maxChangedBytes` 默认 `65536`（可配置更小正整数）；不设置 `maxChangedSubtrees`。
- 传给 `proposer.agent` 的 `editConstraints`：`{ allowedPaths: entries.map(e => e.path), maxChangedFiles, maxChangedBytes }`（上游 `checkTarget` 仅允许这三个键加 `maxChangedSubtrees`）。

## 2. `verifyCandidateDiff(parentFiles, candidateFiles, targetSpec)`

输入规范化文件映射 `Map<path, { mode, bytes }>`（已过 `parseFileTree`），按以下**固定顺序**判定，命中即返回对应 `reasonCode`：

1. 增删类型：任何 `added` 或 `deleted` → `TARGET_CHANGE_TYPE_NOT_ALLOWED`。
2. 变更文件 `mode` 与父版本不同 → `TARGET_MODE_CHANGED`。
3. 变更路径不在 `allowedPaths` 或命中 `protectedPatterns` → `TARGET_PATH_NOT_ALLOWED`，`violatedPaths` 列出全部违规路径。
4. 变更文件数 `> maxChangedFiles` → `TARGET_MAX_FILES_EXCEEDED`。
5. 变更后文件新字节数之和 `> maxChangedBytes`，或任一修改后文件为 0 字节/非合法 UTF-8 → `TARGET_MAX_BYTES_EXCEEDED` / `TARGET_CONTENT_INVALID`。

输出：`{ passed, reasonCode, changedPaths, addedPaths, deletedPaths, modifiedPaths, violatedPaths, changedBytes, diff }`；`diff` 每项 `{ path, change, beforeSha256, afterSha256, beforeBytes, afterBytes, summary }`，`summary` 单文件 ≤ 2000 字符，作为 `rsi_rounds.candidate_diff` JSON 落库。与上游 `application.harness` 的 `checkTarget`/`verifyActivation`/`verifyFields`/`candidateResourceDigest` 构成双检，两道都通过才算合规候选。

## 3. `baseline.directory` 路径解析（对齐上游）

上游 `files.ts::initialize` 使用 `resolve(services.rootDirectory, baseline.directory)`，而 `target.schema` 相对 recipe 文件所在目录解析（`Binding.resolve`）。`recipe-generator.mjs` 生成实验专属 Recipe 时须按 `createRuntime({ rootDirectory })` 的取值设定 `baseline.directory`（相对 `rootDirectory` 或绝对路径），并在 `validate.mjs` 中显式传 `rootDirectory: workspace`。不设置 `application.config.harness` 与 `application.config.resources`。
