# 知识网络 JSON Schema 与 DAG 规则（v0.1）

## 1. 顶层结构：`courses/<courseId>.json`

```json
{
  "schemaVersion": 1,
  "courseId": "py-data",
  "title": "6 周入门 Python 数据分析",
  "createdAt": "2026-12-30",
  "updatedAt": "2026-12-30",
  "objectives": [
    {
      "id": "obj-01",
      "text": "运用 pandas 完成 CSV 读取、缺失值清洗与类型转换",
      "bloomLevel": "应用",
      "criteria": "在给定脏数据表上独立输出零 NaN 主键的清洗后 DataFrame"
    }
  ],
  "nodes": [
    {
      "id": "py-data:n01",
      "canonicalKey": null,
      "name": "Series 与 DataFrame",
      "definition": "pandas 中分别表示一维带标签数组与二维带行列索引表格的核心数据结构。",
      "hook": "为什么普通 Python 列表求和慢，而 DataFrame 一行代码能算完百万行？",
      "plainSummary": "把 DataFrame 想象成会写代码的超级 Excel 表，每一列就是一根自带行号的 Series。",
      "symbolTable": [
        { "symbol": "df.shape", "meaning": "返回表格的 (行数, 列数) 元组" },
        { "symbol": "df.loc", "meaning": "按标签索引行和列" }
      ],
      "bloomLevel": "理解",
      "difficulty": 2,
      "stage": 1
    }
  ],
  "edges": [
    {
      "from": "py-data:n01",
      "to": "py-data:n02",
      "type": "前置依赖"
    }
  ]
}
```

## 2. 字段约束

| 字段 | 约束 |
| :--- | :--- |
| `schemaVersion` | 固定为整数 `1` |
| `courseId` | 必须匹配正则 `^[a-z0-9][a-z0-9-]{0,63}$`（禁止 `/`、`\`、`..`、大写、空格） |
| `createdAt` / `updatedAt` | 严格本地时区 `YYYY-MM-DD`（由 MCP 自动维护） |
| `objectives[]` | 非空数组；每项含非空 `id`（不重复）、`text`、`bloomLevel`、`criteria` |
| `nodes[].id` | 强制命名空间 `<courseId>:<nodeId>`，课程内唯一 |
| `nodes[].canonicalKey` | **可选字符串或 `null`**；预留给 v0.2 跨课程概念复用与自动合并。v0.1 不执行自动合并 |
| `nodes[].name` / `definition` / `hook` / `plainSummary` | 必填非空字符串 |
| `nodes[].symbolTable[]` | 数组，元素为 `{ symbol: string, meaning: string }`；编程/数学/统计类必填非空，其他学科可为 `[]` |
| `nodes[].bloomLevel` | 枚举：`记忆` / `理解` / `应用` / `分析` / `评价` / `创造` |
| `nodes[].difficulty` | 整数 `1–5` |
| `nodes[].stage` | 整数 `>= 1`，代表学习阶段/分层列 |
| `edges[].from` / `to` | 必须存在于 `nodes[].id`，禁止自环（`from === to`） |
| `edges[].type` | 允许：`前置依赖` / `对比` / `应用` / `包含` / `因果`；禁用：`相关` / `涉及` / `有关` / `关联` |

## 3. DAG 与 `stage` 分层约束
1. 对于 `前置依赖` 边，约定 **`from` 是前置知识点，`to` 是依赖它的后续知识点**。
2. 全体 `前置依赖` 边组成的有向图必须为 **DAG（无环图）**，MCP Server 使用 Kahn 拓扑排序检测并拦截环路。
3. 全体 `前置依赖` 边必须满足 **`from.stage <= to.stage`**，防止离线天赋树出现倒挂回边：
   - 默认（`normalizeStages: false`）：发现倒挂立即拒收写入，并返回冲突边列表 `stageConflicts[]`。
   - 传入 `normalizeStages: true`：按拓扑最长路径自动重排 `stage`（满足 `from.stage < to.stage`），并返回 `stageChanges[]`。
4. 次要关系边（`对比`、`应用`、`包含`、`因果`）不参与 DAG 与 `stage <=` 强约束，但在 HTML 天赋树中默认可开关显示。
