# Implementation Plan · R01 DSH 插件挂载与 Benchmark 后台预览

**Branch** `main` · **Date** 2026-12-10 · **Spec** [R01 需求规格](spec.md)

**关联变更** `paper-agent-benchmark-platform / R01`。[OpenSpec 拆分记录](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md)

## Summary

在 DSH `0.2.2-rc.5` 的本机 Web 宿主复用项目 Cordis 插件。维护者从宿主侧栏打开主面板，看到 Benchmark 标题和静态评测区域。R01 通过 UC-01 独立验收，为 R02 提供同一个插件入口和后台预览。

## Technical Context

| 项目 | 计划 |
| --- | --- |
| Language/Version | Host 入口为 JavaScript ESM；Browser 入口为经典脚本（无 ESM `import`/`export`，适配 DSH `/plugins/??...` 路由）。锁定的 DSH CLI 要求 Node `>=24.9.0`，其源码工作区使用 pnpm `11.28.5`。 |
| Primary Dependencies | DSH `0.2.2-rc.5`、Cordis、宿主的 React 和 `slots`。 |
| Storage | 标题和评测样例随插件包交付。 |
| Testing | `node --check` 验证两处入口语法，`node --test` 验证契约与交互，使用临时 DSH home 完成本机 Web UC-01。 |
| Target Platform | Linux 本机 DSH Web。阶段载体冒烟另在同版官方 Windows x64 Desktop 验证。 |
| Project Type | DSH Web Cordis 插件。 |
| Performance Goals | 打开主面板后直接展示随包交付的静态内容。 |
| Constraints | 使用锁定 DSH 的插件扩展点和宿主主题变量。 |
| Scale/Scope | 一个侧栏入口和一个 Benchmark 静态预览页。 |

## Constitution Check

| 原则 | 规划与设计复核 |
| --- | --- |
| I. 需求可验收 | UC-01 和 SC-001 覆盖 FR-001 的装载与入口以及 FR-002 的预览内容。 |
| II. 改动围绕需求 | 设计沿用现有插件包、模块工厂和面板标识，数据随插件包交付。 |
| III. 验证覆盖受影响的行为 | 验收从真实 DSH Web 侧栏进入，检查主面板和静态内容，记录版本、截图与错误信息。 |

## Project Structure

### Documentation (this feature)

```text
specs/001-dsh-benchmark-console/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── contracts/host-ui.md
└── quickstart.md
```

### Source Code (repository root)

```text
packages/dsh-benchmark/
├── package.json
├── cordis.patch.yml
├── index.js
├── src/
│   └── client/
│       └── index.js
└── tests/
    └── plugin.test.mjs

profiles/web/
└── cordis.patch.yml
```

**Structure Decision** 按最新 `spec.md` 与 `architecture.md` 将原 `clients/dsh-plugin/` 迁入 `packages/dsh-benchmark/`，Browser 源码放在 `src/client/index.js`（零构建经典脚本，直接满足 DSH `/plugins/??...` 加载与 `node --check`），项目级 Web 覆盖放在 `profiles/web/cordis.patch.yml`，并补充 `node --test` 契约与组件回归测试。[项目插件清单](../../packages/dsh-benchmark/package.json) · [项目 Web 覆盖](../../profiles/web/cordis.patch.yml)

## Implementation Approach

1. **FR-001 装载与入口** 沿用 Cordis 补丁和 Browser 模块工厂，用 `paper-benchmark-preview` 关联 `sidebar.panellist.id` 与 `main.key`。通过本机 `web` profile 装载项目插件。
2. **FR-002 预览内容** 将现有预览组件完善为 `PreviewBenchmark`，在主面板呈现 Benchmark 标题与有明确边界的静态评测区域。复用宿主 React、主题和字体。
3. **SC-001 独立验收** 按验收指南从真实宿主侧栏进入，检查主面板对应关系及可见内容。阶段验收还包括 Task 1.0 的 Windows 冒烟，可与 R01 并行。

调研记录了锁定宿主的接入依据，数据模型和契约规定可观察的行为，验收指南给出运行步骤。[调研](research.md) · [数据模型](data-model.md) · [宿主与插件契约](contracts/host-ui.md) · [验收指南](quickstart.md)
