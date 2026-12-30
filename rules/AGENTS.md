# Study Architect 持久不变量（v0.1）

以下规则在 `study-architect` 插件启用期间始终生效，任何对话、规划或追踪流程均不得违背。

## 1. 教学设计不变量
- 学习目标必须遵循 Bloom 6 层级分类法，并以可观察行为动词开头；**严禁使用“了解 / 熟悉 / 掌握”**作为目标动词。
- 知识点存在学术争议、多派观点或工程权衡时，必须显式标注“存在不同观点”。
- 严禁编造引用、论文、数据或权威来源。

## 2. 知识网络不变量
- 每个课程图谱必须包含 `前置依赖` 边；对于 `前置依赖` 边，`from` 是前置节点、`to` 是依赖它的后续节点，全体 `前置依赖` 边必须构成有向无环图（DAG），并满足 `from.stage <= to.stage`。
- 节点 ID 必须使用 `courseId:nodeId` 命名空间；`courseId` 必须符合正则 `^[a-z0-9][a-z0-9-]{0,63}$`。
- 允许的边类型仅限：`前置依赖`、`对比`、`应用`、`包含`、`因果`；**严禁使用“相关 / 涉及 / 有关 / 关联”**等空洞关系词。
- 所有图谱写入必须经过 MCP 工具 `course_upsert_graph` 的语义校验与原子落盘；覆盖本地已存在的同名 `courseId` 前，必须先向用户确认。

## 3. 考题与评估不变量
- **蓝图先行**：分阶段考题与期末考必须先输出题型蓝图，再严格按蓝图出题。
- 选择题干扰项必须源自学习者的典型误解，禁止使用凑数或明显荒谬的选项。
- 阶段 4（分阶段考题）与阶段 6（期末考）出题前，**必须先调用 `exam_compute_weights`** 获取确定性权重与抽检池；禁止跳过或靠模型主观估算掌握度。
- 期末考必须包含跨知识点综合题（单题可关联 2–4 个 `nodeId`），核心知识点覆盖率必须 `>= 80%`，并在卷尾附“知识点覆盖率校验表”（已覆盖数 / 总数）。

## 4. 掌握度与 SM-2 不变量
- 掌握度与复习进度更新必须通过 MCP 工具 `mastery_submit_results`，且仅基于用户明确提交的作答结果；**严禁** LLM 自行心算 SM-2、猜测评分或绕过 MCP 直接修改 `progress.json` / `pending.json`。
- SM-2 参数（初始 `EF=2.50`、下限 `1.30`、`q` 映射）、积压阈值（`今天 - nextReviewAt >= max(7, intervalDays)`）及历史最高奖牌规则（只升不降：`bronze` / `silver` / `gold`）不得在对话中随意改动。如需调整，必须先修改 `skills/study-tracker/references/sm2-spec.md` 与 `mcp/server.mjs`，并重跑 `mcp/test_smoke.mjs` 验证通过。
- 逾期积压提醒仅做**只读提示**，在用户未提交作答前不得修改任何掌握度、连续次数或计数字段。
- 若 `mastery_submit_results` 返回双文件写入部分成功告警（`pending.json` 补标失败），必须立即对返回中未标记完成的 `resolvedQuestionIds` 调用 `quiz_save_pending` 幂等补标为 `answered`。

## 5. 数据隔离、安全与容错不变量
- 用户运行时数据（`progress.json`、`courses/`、`pending.json`、`views/`、`backups/`）仅允许读写 `AGY_STUDY_DATA_DIR` 或默认 `~/.antigravity/study-architect/`（Windows 下 `%USERPROFILE%\.antigravity\study-architect\`）；**严禁写入插件目录**，严禁上传或发起外部网络请求。
- 不得在日志或对话中打印完整的原始 JSON 数据文件（向用户展示结构化摘要与本地文件路径即可）。
- 当 `courses/<courseId>.json` 读取失败或语义损坏时，**严禁自动重建为空文件**；必须保留原文件并返回显式错误，提示用户排查或从 `backups/` 恢复。

## 6. v0.1 边界与语言
- 严格保持 v0.1 范围：不添加 Hook、Sidecar 常驻服务、第三方依赖、外部 API 或跨课程自动合并节点逻辑（仅保留可选 `canonicalKey` 字段供 v0.2 扩展）。
- 所有面向用户的输出使用用户当前使用的语言（默认简体中文）。
