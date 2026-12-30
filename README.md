# 学习架构师（study-architect）v0.1.0

面向 Antigravity 的纯本地、零第三方依赖、离线优先的学习规划与复习调度插件。

## 三层架构
1. **教学与规则层**（`skills/` + `rules/AGENTS.md`）：Bloom 6 层级目标、DAG 知识网络、知识点卡片、蓝图先行考题、误解型干扰项与综合期末考。
2. **本地确定性引擎层**（`mcp/server.mjs`）：基于 Node.js ESM 标准库的 stdio MCP Server（NDJSON），负责图谱校验、DAG/分层检查、SM-2 精确计算、权重与抽检池、待答题管理、原子写入、备份恢复与 HTML 导出。
3. **离线表现层**（`views/<courseId>.html`）：单文件零外网依赖的交互天赋树，支持分层着色、点击高亮前置/后续、筛选搜索、详情抽屉与一键复制学习/复习提示词。

## 环境要求
- Node.js（推荐 v18+，本机实测 `v22.23.5`）
- 无需 `npm install` 或 `pip install`，无任何外部依赖

## 校验与安装

```bash
# 1. 严格校验插件结构与 manifest
agy plugin validate --strict ./study-architect

# 2. 本地安装插件
agy plugin install ./study-architect

# 3. 确认已安装并启用
agy plugin list
```

> 说明：本插件使用 Antigravity 原生清单结构，`plugin.json` 存放元信息，`mcp_config.json` 通过 `${PLUGIN_ROOT}/mcp/server.mjs` 声明本地 stdio MCP Server（运行时服务名为 `study-architect_engine`），不依赖当前工作目录（`cwd`）。

## 双 Skill 触发边界

| Skill | 适用场景 | 示例触发语 |
| :--- | :--- | :--- |
| `study-architect` | 规划新课程、生成完整六类学习包、构建知识网络与蓝图考题 | “我想用 6 周入门 Python 数据分析，生成学习包”“帮我做概率论基础的期末考” |
| `study-tracker` | 提交作答、更新掌握度、日常复习推荐、查待答题/积压、导出天赋树 | “我做完了这 3 题，第 1 题答对且自信…”“今天学什么”“查看进度并导出天赋树” |

## MCP 工具清单（8 个）

| 工具名 | 读写 | 职责 |
| :--- | :--- | :--- |
| `course_upsert_graph` | 写 | 校验课程图谱（`courseId` 正则、命名空间、禁用关系词、DAG 无环、`from.stage <= to.stage`），备份旧文件并原子写入，可选自动重排 stage 与导出 HTML |
| `course_get_overview` | 只读 | 返回单课程或全部课程概览（已解锁、到期、只读积压提醒、奖牌分布、`open` 待答题数；自动忽略孤儿进度记录但不删除） |
| `study_recommend_next` | 只读 | 推荐 1 个到期/薄弱复习点 + 1 个已解锁未学新节点（含回退原因与开场提示词） |
| `exam_compute_weights` | 只读 | 按基线 `1.0`、到期 `×2.0`、低掌握 `×1.5`（上限 `3.0`）计算权重与 `10%–20%` 抽检池（支持双向回退） |
| `quiz_save_pending` | 写 | 原子新增/更新 `pending.json`（保留完整 `questionText`、`options[]`、`rubric`，支持幂等补标 `answered`/`dismissed`） |
| `quiz_list_pending` | 只读 | 查询待答题（支持按 `courseId`、`status` 过滤，默认 `open`） |
| `mastery_submit_results` | 写 | 校验节点存在性、`submissionId` 幂等防重、同节点取最低 `q`、SM-2 与只升不降奖牌更新；先写 `progress.json` 再更新 `pending.json` |
| `graph_export_view` | 写 | 生成或刷新单文件离线 HTML 天赋树 `views/<courseId>.html` |

## 数据目录与环境变量

- **解析优先级**：环境变量 `AGY_STUDY_DATA_DIR` ＞ 默认 `~/.antigravity/study-architect/`（Windows 下为 `%USERPROFILE%\.antigravity\study-architect\`）。
- **目录结构**（严禁写入插件目录）：
  - `courses/<courseId>.json`：课程知识图谱（跨会话恢复）
  - `progress.json`：掌握度与 SM-2 状态
  - `pending.json`：待答题与断点续答
  - `views/<courseId>.html`：单文件离线交互天赋树
  - `backups/`：自动备份目录，命名 `<filename>.bak.YYYYMMDD-HHMMSS`

临时指定测试数据目录运行冒烟测试：
```bash
node ./study-architect/mcp/test_smoke.mjs
```

## 打开离线天赋树
直接用任意浏览器双击或命令行打开 `views/<courseId>.html`（纯 `file://` 离线可用，零外网请求）：
- **macOS**：`open ~/.antigravity/study-architect/views/<courseId>.html`
- **Linux**：`xdg-open ~/.antigravity/study-architect/views/<courseId>.html`
- **Windows**：`start "" "%USERPROFILE%\.antigravity\study-architect\views\<courseId>.html"`

支持拖拽平移、滚轮缩放、重置视图、按阶段/状态筛选、关键词搜索、切换次要关系边、点击节点高亮直接前置（蓝）/后续（绿），并在右侧抽屉一键复制学习/复习提示词（含 `file://` 剪贴板兼容回退）。

## 手动查看与重置方法

- **查看目录内容**：
  - macOS / Linux：`ls -la ~/.antigravity/study-architect/`
  - Windows (PowerShell)：`Get-ChildItem "$env:USERPROFILE\.antigravity\study-architect"`
- **仅重置某课程掌握度/全部进度**（保留课程图谱）：先备份 `progress.json`，再删除 `~/.antigravity/study-architect/progress.json`（下次调用自动重建空文件）。
- **完全重置全部本地数据**：先备份整个 `~/.antigravity/study-architect/` 目录，再删除该目录（或清空 `courses/`、`progress.json`、`pending.json`、`views/`）。
- **恢复损坏的课程图谱**：当 `courses/<courseId>.json` 损坏时，引擎会保留原文件并报错，请从 `backups/` 中挑选最近的 `<courseId>.json.bak.*` 复制回 `courses/<courseId>.json`。

## 已知限制（v0.1 边界）
- 不含 Hook、Sidecar 常驻服务、账号系统与云端同步。
- 不支持跨课程自动合并节点（节点 Schema 已预留可选 `canonicalKey` 字段供 v0.2 扩展）。
- 不发网络请求、不调用外部 API、不嵌入教学视频。
- 逾期积压仅作只读提醒，不自动修改掌握度或计数。
- 若宿主平台无法在对话中动态覆盖 MCP 进程环境变量，验收用例 B/C/D 可通过直连 stdio 的测试脚本指定独立 `AGY_STUDY_DATA_DIR` 执行。
