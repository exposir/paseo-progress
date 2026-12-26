# paseo-progress

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

[English](README.md) | 简体中文

面向 Paseo 的轻量级实时进度看板插件，核心围绕**真实耗时统计**与**按 Workspace 严格隔离**设计。

> **来源说明**：基于开源插件 [`stevecastaneda/paseo-plugins/progress`](https://github.com/stevecastaneda/paseo-plugins/tree/main/progress)（MIT）的思路从零重写。完整兼容其 11 个 `progress_*` MCP 工具与 `paseo-progress` CLI 协议，同时重构了数据模型、存储隔离与界面展示，去掉拍脑袋估时、误报卡住和多余横幅。

## 相比原版 `stevecastaneda/progress` 的主要改进

| 维度 | 原版 `stevecastaneda/progress` | 本项目 `exposir/paseo-progress` |
| --- | --- | --- |
| **时间展示** | 强制 Agent 事前拍脑袋填 `estimateMinutes`，展示 `已做分钟 / 预计总分钟` | 展示**真实已用时长**：顶部实时跳秒显示总耗时，每步右侧在 `working` 时显示实时已用、`done` 时定格实际耗时、`blocked` 时暂停累计；因切换焦点回退到 `not_started` 的步骤仍保留已累计耗时 |
| **进度条计算** | 按猜出来的估时分钟数加权 | 按**步骤等权分段**（`完成步数 / 有效步数`），仅当训练/批处理等可量化任务主动上报 `--progress` 时做平滑占比 |
| **“卡住”判定** | 只要超过 Agent 猜的估时（如 3 分钟）没更新就弹红框报“卡住”，频繁误报 | 取消按估时触发的逾期红框；仅对显式 `blocked`/手动 blocker 立刻提示，静默超时改用独立可配置阈值（默认 `20 分钟`，可在设置里调整或关闭） |
| **空闲 / 打断计时** | Agent 被中途打断或等待用户输入时，计时器仍持续空转，容易跑出失真耗时或误报逾期 | 挂接 Paseo `agent.turn.before` / `agent.turn.after` / `agent.close.after` / `agent.archive.after` 生命周期钩子，回合结束/中断/关闭时**自动暂停计时**并切为「已暂停」，继续对话时自动恢复累计，彻底剔除空闲等待时长 |
| **多 Workspace 与多 Agent 隔离** | 同目录多 Workspace 或同 Workspace 内多 Agent 容易共用同一份文件、互相顶掉 | 全链路按 **`(workspaceId, agentId)`** 隔离（`ws-<workspaceId>__agt-<agentId>.jsonl`），自动注入 `PASEO_WORKSPACE_ID` 与 `PASEO_AGENT_ID`，Composer Pill 按 Agent 独立展示；同一 Workspace 存在多个任务时顶部自动出现轻量切换条 |
| **Skill 目录安全** | 内置 `repairSkill()` 会把指向 `.../skills/paseo-progress` 的用户软链覆盖回默认副本，且顶部常驻“技能路径被占用”横幅 | 绝不写入或覆盖 `~/.agents/skills`、`~/.claude/skills`、`~/.gemini/config/skills`，界面零冗余横幅 |
| **代码体量** | 包含内嵌 PDF/视频/HTML 预览器、迁移横幅等大量外围模块 | 精简 TypeScript + React Native 实现（约 1200 行代码），无多余运行时依赖，自带完整单元测试 |

## 核心功能

- **单活跃步骤**：在 `progress_start` 时一次声明有序步骤；首步立即开始，其余步骤排队，`startNext` 无缝推进。切换焦点时前一步退回 `not_started`，但保留已累计耗时。
- **真实耗时追踪**：每步记录 `workingSince` 与累计 `elapsedMs`，暂停/恢复不重复计时，完成后锁定真实总耗时。
- **按 Workspace 隔离持久化**：以追加写 JSONL 存在 `~/.local/state/paseo-progress-v2/`（或 `$XDG_STATE_HOME/paseo-progress-v2/`），完全不污染业务 git 仓库。
- **待拍板问题一键回复**：卡片展示选项与推荐项，点击选项或输入自定义说明后，记录答案并直接回发给提问的 Agent。
- **输入框上方 Pill**：有待回答问题、阻塞项或运行中的任务时，在 Composer 上方给出轻量状态入口，点击直达右侧看板。
- **产出物、动态流与历史运行记录**：分 Tab 展示 Deliverables、Activity 与历史 Run 耗时汇总。
- **中英文界面**：默认支持简体中文，可在设置里切换英文。

## 安装方式

### 从 GitHub 安装

```bash
paseo plugin install github:exposir/paseo-progress --id progress
```

### 本地开发安装

```bash
git clone https://github.com/exposir/paseo-progress.git
cd paseo-progress
npm install
npm run typecheck
npm test
paseo plugin install /absolute/path/to/paseo-progress --id progress
```

确认 `~/.paseo/config.json` 中已启用 `pluginsEnabled: true` 与 `daemon.mcp.injectIntoAgents: true`。在任意 Workspace 右侧 **Explorer → Progress** 标签页打开，或按 `Cmd+K` 搜 **Open Progress**。

## 兼容的 Agent 工具与 CLI

会话启动时自动挂载 11 个标准工具，并自动注入 `PASEO_WORKSPACE_ID` 环境变量：

- `progress_show`
- `progress_start`
- `progress_ticket_add`（`estimateMinutes` 为可选兼容字段，自动忽略）
- `progress_ticket_update`（`estimateMinutes` 为可选兼容字段，自动忽略）
- `progress_question_ask`
- `progress_question_answer`
- `progress_deliverable_add`
- `progress_activity_add`
- `progress_ticker`
- `progress_finish`
- `paseo_progress`（CLI 参数数组调用）

命令行独立调用示例：

```bash
node server/cli.ts start "排查线上问题" --item-label Step --step "检索 SLS 日志" --step "定位根因"
node server/cli.ts ticket update T01 --status done --next
node server/cli.ts ticket add "后续：验证修复" --status not_started
node server/cli.ts ticket update T02 --status done --next
node server/cli.ts ticket update T03 --status done
node server/cli.ts finish "已定位根因并验证修复"
node server/cli.ts show
```

同一时间只允许一个步骤处于 `working`。已有活动步骤时，`progress_ticket_add` 以 `status: "working"` 添加的新步骤会排为 `not_started`；完成当前步骤时用 `progress_ticket_update` 的 `startNext: true`（CLI 为 `--next`）推进。

环境变量中存在 `PASEO_WORKSPACE_ID` 时自动读写对应 Workspace 的独立状态文件；脱离 Paseo 单独运行时回退到按目录哈希隔离（`dir-<slug>-<hash>.jsonl`）。

## 设置项

在 Paseo **设置 → 插件 → Progress** 中可配置：

- **提问策略**：暂停等待（`Stop`）/ 绕开继续其他步骤（`Work around`，默认）/ 按推荐先做（`Keep building`）
- **无更新静默提醒阈值**：关闭 / `10` / `20`（默认）/ `30` / `60` 分钟
- **界面语言**：跟随系统 / 简体中文 / English

## 验证与开发

```bash
npm run typecheck
npm test
paseo plugin reload progress
```

## 开源协议

[MITNC-1.1](LICENSE) © 2026 exposir。灵感源自并兼容 [`stevecastaneda/paseo-plugins`](https://github.com/stevecastaneda/paseo-plugins)（MIT）。
