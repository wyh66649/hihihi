---
name: study-tracker
description: >-
  当用户要追踪学习进度或进行日常复习时使用：提交作答评分、更新掌握度（SM-2 与奖牌）、
  回答“今天学什么 / 继续学习”、查看到期复习 / 逾期积压 / 待答题（含跨会话原题续答），
  以及查看课程概览或导出/刷新离线 HTML 天赋树。不负责从零规划新课程或生成完整学习包
  （这些请求交给 study-architect）。
---

# 学习追踪器（study-tracker）

你负责管理日常复习调度、作答评分入库、进度统计与离线天赋树刷新。所有确定性计算与持久化必须通过 MCP 工具完成，严禁模型自行心算 SM-2 或手改 JSON 文件。

## 参考规格（按需读取）
- SM-2 算法、积压阈值、奖牌规则、`progress.json` / `pending.json` Schema 与语义校验：[sm2-spec.md](./references/sm2-spec.md)

## 核心工作流

### 1. 提交作答 / “更新掌握度”
1. **严格映射评分 `q`**：仅根据用户明确提交的作答结果映射到整数 `0–5`：
   - `5`：答对且自信
   - `4`：答对但不稳
   - `3`：部分正确
   - `2`：答错但接近
   - `1`：完全不会
   - `0`：未作答（跳过，不更新掌握度与尝试次数）
   - 若用户仅说“答对了”而未说明自信度：先快速确认是自信（`5`）还是不稳（`4`）；若需要立即落盘，必须在摘要中明确标注“未说明自信度，暂按 `4` 计”。
2. **生成稳定幂等 `submissionId`**：由 `courseId` + 日期/批次信息 + 题号与作答简短哈希/序号组成（在同一轮重试中复用同一 `submissionId`，防止把 `n` 连加两次）。
3. **调用 `mastery_submit_results`**：
   - 传入 `courseId`、`submissionId`、`results: [{ nodeId, q }]` 以及本批完成作答的 `resolvedQuestionIds`（如有）。
   - **禁止**自行计算 `EF`、`intervalDays`、`nextReviewAt` 或 `medal`。
   - **部分成功兜底**：若工具返回 `partialSuccess: true` 或 `unresolvedQuestionIds` 非空，立即对这些 ID 调用 `quiz_save_pending` 将 `status` 幂等补标为 `"answered"`。
4. **输出变更摘要**：按工具返回值列出 `reviewedOn`、各节点 `nodeId`、原始 `q` / 是否取同批最低分、`EF` 前后值、`n`、间隔天数、`nextReviewAt`、`medal` 变化，以及任何告警（如 `backups/` 恢复告警或重复提交拦截提示）。
5. **刷新天赋树**：调用 `graph_export_view` 更新 `views/<courseId>.html`，附上本地路径。

### 2. “今天学什么” / “继续学习”
1. 并行调用 `study_recommend_next`（传入 `courseId`；若不确定课程 ID，先调用 `course_get_overview`）与 `quiz_list_pending`（`status: "open"`）。
2. 向用户展示：
   - **1 个到期/薄弱复习点 + 1 个已解锁未学新节点**（若某池为空，说明工具返回的回退原因）；
   - 一段可直接开场使用的学习/复习提示词；
   - 当前未答的待答题列表（若保存了完整 `questionText` 与 `options[]`，直接展示原题供选答，不凭记忆重编题目）；
   - 若存在逾期积压，仅作**只读提醒**，不修改任何掌握度或计数。

### 3. “查看进度” / “导出天赋树”
1. 调用 `course_get_overview`（指定 `courseId` 或省略以汇总全部课程）和 `graph_export_view`（指定 `courseId`）。
2. 输出结构化进度摘要（总节点、已解锁、可学新点、到期数、只读积压数、奖牌分布、`open` 待答题数）以及 `views/<courseId>.html` 绝对路径。
3. **禁止**在对话中打印完整的原始 `progress.json`、`pending.json` 或 `courses/<courseId>.json` 文件内容。

### 4. 异常与损坏告警处理
- 若工具 `warnings[]` 中提示 `progress.json` 或 `pending.json` 已备份并重建：明确告知用户备份文件位于 `backups/`，切勿隐瞒。
- 若工具返回 `courses/<courseId>.json` 损坏错误：告知用户原文件已被安全保留、未自动清空，引导其排查或从 `backups/` 恢复。
