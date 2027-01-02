# paper-agent 仓库约定

- 处理 Git、确认范围、代码评审或验收时，先查项目的 [软件工程规范](.agents/skills/software-standards/SKILL.md)。按用户已经授权的范围推进。
- 大需求用 OpenSpec 定义和拆分。每个小需求在对应目录用 Spec Kit 推进。需求调整、验收和归并按 [开发工作流](.agents/skills/software-standards/references/workflow.md) 执行。范围明确的小改动可直接处理。
- 沿用当前工作区和分支。`main`、`dev` 和个人 `feature` 由用户管理，小需求用规格目录区分。提交、分支操作和远端合并遵循 [Git 规范](.agents/skills/software-standards/references/git.md)。
- `vendor/dsh/` 是固定到所选官方提交的 Git 子模块，`dsh-mirror` 只同步 DSH 官方历史。Agent 拟修改 DSH 源码时，先说明变更及影响并取得用户确认，获准的补丁在独立分支维护。[DSH 维护方式](vendor/README.md)
- 论文知识库 TransferAttack Wiki 以 Git 子模块固定在 `vendor/transferattack-wiki/`，语料版本与 OKF 根由 `vendor/transferattack-wiki.lock.json` 记录，索引入口为 `vendor/transferattack-wiki/wiki/index.md`。读取论文、核对引用或使用 `research-wiki` 等 Skill 时以此语料为准。[子模块与知识库维护](vendor/README.md)
- 在正常使用入口验证改动，记录实际执行的检查、结果和待验证项。需要核对构建、兼容性或安全与隐私时，查阅 [工程规范](.agents/skills/software-standards/references/engineering.md)。
