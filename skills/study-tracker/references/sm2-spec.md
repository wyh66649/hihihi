# SM-2 调度算法、奖牌与数据 Schema 规格（v0.1）

> 本文件与 `mcp/server.mjs` 保持严格一致。如需调整参数或公式，必须先修改本文件与 `mcp/server.mjs`，并重跑 `node study-architect/mcp/test_smoke.mjs` 全部通过。

## 1. 本地日期基准
- 所有日期格式均为 `YYYY-MM-DD`，严格使用**系统本地时区**（禁止用 UTC 字符串截取日期）。
- 日期差计算使用解析后的 `(年, 月, 日)` 日历天差，避免夏令时 23h/25h 引起的误差。

## 2. 作答质量 `q` 映射

| `q` 值 | 含义 | 处理方式 |
| :--- | :--- | :--- |
| `5` | 答对且自信 | 执行 SM-2（EF `+0.10`） |
| `4` | 答对但不稳 | 执行 SM-2（EF `0.00`） |
| `3` | 部分正确 | 执行 SM-2（EF `-0.14`） |
| `2` | 答错但接近 | 重置 `n=0`，间隔 `1` 天（EF `-0.32`） |
| `1` | 完全不会 | 重置 `n=0`，间隔 `1` 天（EF `-0.54`） |
| `0` | 未作答 | **跳过**，不更新 `totalAttempts`、`n`、`EF`、`nextReviewAt`、`medal` |

- 若同批提交中同一 `nodeId` 出现多题（非 0 分），取该节点本次**最低 `q` 值**合并为一次 SM-2 更新。

## 3. SM-2 精确公式
- 初始值：`repetitions = 0`，`easeFactor = 2.50`，`intervalDays = 0`，`totalAttempts = 0`，`medal = "none"`。
- 简易度更新（保留 2 位小数，下限 `1.30`）：
  `EF' = max(1.3, round(EF + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)), 2))`
- 连续答对次数 `n` 与间隔天数 `intervalDays`：
  - 当 `q >= 3`：`n = n + 1`；若 `n == 1` → `1` 天；若 `n == 2` → `6` 天；若 `n >= 3` → `round(上次间隔 × EF')`。
  - 当 `q < 3`：`n = 0`，`intervalDays = 1`（`EF` 按公式下调并受 `1.30` 下限保护）。
- 下次复习日期：`nextReviewAt = 今天 + intervalDays`（本地 `YYYY-MM-DD`）。

## 4. 历史最高奖牌（只升不降）
奖牌与当前 SM-2 调度解耦，比较等级：`none(0) < bronze(1) < silver(2) < gold(3)`。
- 首次 `q >= 3` → 候选 `bronze`
- `n >= 2` → 候选 `silver`
- `n >= 3` → 候选 `gold`
- 最终奖牌取 `max(原奖牌, 候选奖牌)`，永不降级。

## 5. 只读积压阈值
- 到期判定：`nextReviewAt <= 今天`。
- 只读积压判定：`今天 - nextReviewAt >= max(7, intervalDays)`。
- 积压仅在读取/推荐/视图中展示提醒，**严禁**在未提交作答时修改任何字段。

## 6. 出题权重规则（`exam_compute_weights`）
- 未入库或 `totalAttempts == 0`：基线权重 `1.0`（主池）。
- 到期复习（`nextReviewAt <= 今天`）：`×2.0`。
- 低掌握度（`EF < 2.0` 或已有作答且 `n == 0`）：`×1.5`。
- 两项同时命中可连乘，**单节点上限 `3.0`**。
- 已掌握且未到期（`n >= 3` 且 `nextReviewAt > 今天`）：划入“抽检池”，目标占总题量 `10%–20%`。
  - 抽检池为空或 `totalQuestions < 5`：自动回退为主池 100%。
  - 主池为空（全部已掌握且未到期）：反向回退为从抽检池按 `EF` 升序、`nextReviewAt` 升序补足题量。

## 7. `progress.json` 与 `pending.json` Schema 与校验

### `progress.json`
```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-12-30",
  "recentSubmissionIds": ["py-data-20261230-b1"],
  "items": {
    "py-data:n01": {
      "repetitions": 1,
      "easeFactor": 2.6,
      "intervalDays": 1,
      "lastReviewedAt": "2026-12-30",
      "nextReviewAt": "2026-12-31",
      "lastQuality": 5,
      "totalAttempts": 1,
      "medal": "bronze"
    }
  }
}
```
- `recentSubmissionIds` 保留最近 **20** 个，用于幂等防重。
- 语义校验要求：`items` 中每条记录必须同时存在全部 8 个键，且 `repetitions >= 0`（整数）、`easeFactor >= 1.3`（有限数）、`intervalDays >= 0`（整数）、`totalAttempts >= 0`（整数）、日期为合法 `YYYY-MM-DD` 或 `null`、`lastQuality` 为 `1–5` 整数或 `null`、`medal` 为枚举值。
- 损坏处理：备份至 `backups/progress.json.bak.YYYYMMDD-HHMMSS` 后重建空结构并返回显式告警。

### `pending.json`
```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-12-30",
  "items": [
    {
      "questionId": "py-data-final-q01",
      "courseId": "py-data",
      "nodeIds": ["py-data:n01", "py-data:n02"],
      "promptSummary": "比较 loc 与 iloc 在布尔索引下的差异",
      "questionText": "完整题干文本...",
      "options": ["A. ...", "B. ...", "C. ...", "D. ..."],
      "rubric": "参考答案与评分要点...",
      "source": "final_exam",
      "createdAt": "2026-12-30",
      "status": "open"
    }
  ]
}
```
- `source` 枚举：`stage_exam` | `final_exam` | `self_check`
- `status` 枚举：`open` | `answered` | `dismissed`
- 损坏处理：备份至 `backups/pending.json.bak.YYYYMMDD-HHMMSS` 后重建空结构并返回显式告警。

### 双文件写入顺序与容错
`mastery_submit_results` 固定先原子写入 `progress.json`，再更新 `pending.json`。若第二步失败，返回 `partialSuccess: true` 与未完成的 `resolvedQuestionIds`，调用方应立即用 `quiz_save_pending` 按 `questionId` 幂等补标为 `answered`。
