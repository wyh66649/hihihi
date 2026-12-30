#!/usr/bin/env node
/**
 * Study Architect v0.1 - Zero-dependency local stdio MCP Server (NDJSON).
 *
 * Protocol invariants:
 * - Transport: newline-delimited JSON (NDJSON) over stdin/stdout (NO Content-Length headers).
 * - Logging: stderr ONLY; stdout is strictly reserved for JSON-RPC 2.0 responses.
 * - Offline: zero network calls, zero third-party dependencies.
 * - Storage: AGY_STUDY_DATA_DIR or ~/.antigravity/study-architect/ (never plugin dir).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

// ============================================================================
// Constants & Enums
// ============================================================================

export const SERVER_NAME = "study-architect-engine";
export const SERVER_VERSION = "0.1.0";
export const DEFAULT_PROTOCOL_VERSION = "2024-11-05";
export const MAX_RECENT_SUBMISSIONS = 20;

export const COURSE_ID_REGEX = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const BLOOM_LEVELS = new Set(["记忆", "理解", "应用", "分析", "评价", "创造"]);
export const ALLOWED_EDGE_TYPES = new Set(["前置依赖", "对比", "应用", "包含", "因果"]);
export const FORBIDDEN_EDGE_TYPES = new Set(["相关", "涉及", "有关", "关联"]);
export const MEDAL_VALUES = new Set(["none", "bronze", "silver", "gold"]);
export const MEDAL_RANK = Object.freeze({ none: 0, bronze: 1, silver: 2, gold: 3 });
export const PENDING_SOURCES = new Set(["stage_exam", "final_exam", "self_check"]);
export const PENDING_STATUSES = new Set(["open", "answered", "dismissed"]);

const PROGRESS_REQUIRED_KEYS = [
  "repetitions",
  "easeFactor",
  "intervalDays",
  "lastReviewedAt",
  "nextReviewAt",
  "lastQuality",
  "totalAttempts",
  "medal",
];

// ============================================================================
// Logging & Utility Helpers
// ============================================================================

function logError(...args) {
  process.stderr.write(`[study-architect] ${args.map(String).join(" ")}\n`);
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function round2(num) {
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

export function escapeJsonForHtml(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// ============================================================================
// Local Date Utilities (Strictly Local Timezone — Never UTC Slicing)
// ============================================================================

export function getLocalToday(now = new Date()) {
  const y = String(now.getFullYear()).padStart(4, "0");
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function isValidDateString(str) {
  if (typeof str !== "string" || !DATE_REGEX.test(str)) return false;
  const [y, m, d] = str.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function addLocalDays(dateStr, days) {
  if (!isValidDateString(dateStr)) {
    throw new Error(`非法日期格式（期望 YYYY-MM-DD）: ${dateStr}`);
  }
  if (!Number.isInteger(days)) {
    throw new Error(`天数增量必须为整数: ${days}`);
  }
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d + days);
  return getLocalToday(dt);
}

export function diffLocalDays(laterDateStr, earlierDateStr) {
  if (!isValidDateString(laterDateStr) || !isValidDateString(earlierDateStr)) {
    throw new Error(`非法日期差参数: ${laterDateStr}, ${earlierDateStr}`);
  }
  const [y1, m1, d1] = laterDateStr.split("-").map(Number);
  const [y2, m2, d2] = earlierDateStr.split("-").map(Number);
  // Use integer calendar midnight difference to stay immune to DST 23h/25h days
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t1 - t2) / 86400000);
}

export function formatBackupTimestamp(now = new Date()) {
  const y = String(now.getFullYear()).padStart(4, "0");
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  return `${y}${m}${d}-${hh}${mm}${ss}`;
}

// ============================================================================
// Data Directory, Path Safety & Atomic Persistence
// ============================================================================

export function resolveDataDir(overrideDir) {
  if (overrideDir && typeof overrideDir === "string" && overrideDir.trim()) {
    return path.resolve(overrideDir.trim());
  }
  const envDir = process.env.AGY_STUDY_DATA_DIR;
  if (envDir && envDir.trim()) {
    return path.resolve(envDir.trim());
  }
  return path.join(os.homedir(), ".antigravity", "study-architect");
}

export function getPaths(dataDir) {
  return {
    root: dataDir,
    progress: path.join(dataDir, "progress.json"),
    pending: path.join(dataDir, "pending.json"),
    coursesDir: path.join(dataDir, "courses"),
    viewsDir: path.join(dataDir, "views"),
    backupsDir: path.join(dataDir, "backups"),
  };
}

export function assertValidCourseId(courseId) {
  if (typeof courseId !== "string" || !COURSE_ID_REGEX.test(courseId)) {
    throw new Error(
      `非法 courseId "${String(courseId)}"：必须匹配正则 ^[a-z0-9][a-z0-9-]{0,63}$，严禁包含 /、\\、.. 或大写/特殊字符。`
    );
  }
  return courseId;
}

export function resolveSafeFile(baseDir, fileName) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, fileName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`路径越界拦截: ${fileName}`);
  }
  return resolvedTarget;
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function atomicWriteText(filePath, content) {
  const dir = path.dirname(filePath);
  ensureDir(dir);
  const rand = crypto.randomBytes(6).toString("hex");
  const tmpPath = path.join(dir, `.tmp.${path.basename(filePath)}.${process.pid}.${Date.now()}.${rand}`);
  let fd;
  try {
    fd = fs.openSync(tmpPath, "w", 0o600);
    const buf = Buffer.from(content, "utf8");
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error during cleanup
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore unlink error during cleanup
    }
    throw err;
  }
}

export function atomicWriteJson(filePath, obj) {
  atomicWriteText(filePath, JSON.stringify(obj, null, 2) + "\n");
}

export function backupFile(filePath, backupsDir, now = new Date()) {
  if (!fs.existsSync(filePath)) return null;
  ensureDir(backupsDir);
  const base = path.basename(filePath);
  const ts = formatBackupTimestamp(now);
  let candidate = path.join(backupsDir, `${base}.bak.${ts}`);
  let seq = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(backupsDir, `${base}.bak.${ts}-${seq}`);
    seq += 1;
  }
  fs.copyFileSync(filePath, candidate);
  return candidate;
}

// ============================================================================
// Validation: Progress & Pending
// ============================================================================

export function createEmptyProgress(today = getLocalToday()) {
  return {
    schemaVersion: 1,
    updatedAt: today,
    recentSubmissionIds: [],
    items: {},
  };
}

export function createEmptyPending(today = getLocalToday()) {
  return {
    schemaVersion: 1,
    updatedAt: today,
    items: [],
  };
}

export function validateProgressData(data) {
  const errors = [];
  if (!isPlainObject(data)) return ["根节点必须是 JSON 对象"];
  if (data.schemaVersion !== 1) errors.push(`schemaVersion 必须为 1，实际为 ${JSON.stringify(data.schemaVersion)}`);
  if (!isValidDateString(data.updatedAt)) errors.push(`updatedAt 非法: ${JSON.stringify(data.updatedAt)}`);
  if (!Array.isArray(data.recentSubmissionIds) || data.recentSubmissionIds.some((x) => typeof x !== "string")) {
    errors.push("recentSubmissionIds 必须为字符串数组");
  }
  if (!isPlainObject(data.items)) {
    errors.push("items 必须为对象");
    return errors;
  }
  for (const [key, item] of Object.entries(data.items)) {
    if (!isPlainObject(item)) {
      errors.push(`items["${key}"] 必须为对象`);
      continue;
    }
    for (const reqKey of PROGRESS_REQUIRED_KEYS) {
      if (!hasOwn(item, reqKey)) {
        errors.push(`items["${key}"] 缺少必填字段 "${reqKey}"`);
      }
    }
    if (!Number.isInteger(item.repetitions) || item.repetitions < 0) {
      errors.push(`items["${key}"].repetitions 必须为 >= 0 的整数`);
    }
    if (typeof item.easeFactor !== "number" || !Number.isFinite(item.easeFactor) || item.easeFactor < 1.3) {
      errors.push(`items["${key}"].easeFactor 必须为 >= 1.3 的有限数值`);
    }
    if (!Number.isInteger(item.intervalDays) || item.intervalDays < 0) {
      errors.push(`items["${key}"].intervalDays 必须为 >= 0 的整数`);
    }
    if (item.lastReviewedAt !== null && !isValidDateString(item.lastReviewedAt)) {
      errors.push(`items["${key}"].lastReviewedAt 必须为 YYYY-MM-DD 或 null`);
    }
    if (item.nextReviewAt !== null && !isValidDateString(item.nextReviewAt)) {
      errors.push(`items["${key}"].nextReviewAt 必须为 YYYY-MM-DD 或 null`);
    }
    if (item.lastQuality !== null && (!Number.isInteger(item.lastQuality) || item.lastQuality < 1 || item.lastQuality > 5)) {
      errors.push(`items["${key}"].lastQuality 必须为 1–5 的整数或 null`);
    }
    if (!Number.isInteger(item.totalAttempts) || item.totalAttempts < 0) {
      errors.push(`items["${key}"].totalAttempts 必须为 >= 0 的整数`);
    }
    if (typeof item.medal !== "string" || !MEDAL_VALUES.has(item.medal)) {
      errors.push(`items["${key}"].medal 非法: ${JSON.stringify(item.medal)}`);
    }
  }
  return errors;
}

export function validatePendingData(data) {
  const errors = [];
  if (!isPlainObject(data)) return ["根节点必须是 JSON 对象"];
  if (data.schemaVersion !== 1) errors.push(`schemaVersion 必须为 1，实际为 ${JSON.stringify(data.schemaVersion)}`);
  if (!isValidDateString(data.updatedAt)) errors.push(`updatedAt 非法: ${JSON.stringify(data.updatedAt)}`);
  if (!Array.isArray(data.items)) {
    errors.push("items 必须为数组");
    return errors;
  }
  data.items.forEach((item, idx) => {
    const p = `items[${idx}]`;
    if (!isPlainObject(item)) {
      errors.push(`${p} 必须为对象`);
      return;
    }
    if (typeof item.questionId !== "string" || !item.questionId.trim()) errors.push(`${p}.questionId 必填`);
    if (typeof item.courseId !== "string" || !COURSE_ID_REGEX.test(item.courseId)) {
      errors.push(`${p}.courseId 非法: ${JSON.stringify(item.courseId)}`);
    }
    if (!Array.isArray(item.nodeIds) || item.nodeIds.length === 0 || item.nodeIds.some((n) => typeof n !== "string" || !n.trim())) {
      errors.push(`${p}.nodeIds 必须为非空字符串数组`);
    }
    if (typeof item.promptSummary !== "string" || !item.promptSummary.trim()) {
      errors.push(`${p}.promptSummary 必填`);
    }
    if (!PENDING_SOURCES.has(item.source)) {
      errors.push(`${p}.source 非法: ${JSON.stringify(item.source)}`);
    }
    if (!isValidDateString(item.createdAt)) {
      errors.push(`${p}.createdAt 非法: ${JSON.stringify(item.createdAt)}`);
    }
    if (!PENDING_STATUSES.has(item.status)) {
      errors.push(`${p}.status 非法: ${JSON.stringify(item.status)}`);
    }
    if (hasOwn(item, "questionText") && item.questionText !== null && item.questionText !== undefined && typeof item.questionText !== "string") {
      errors.push(`${p}.questionText 必须为字符串或 null`);
    }
    if (
      hasOwn(item, "options") &&
      item.options !== null &&
      item.options !== undefined &&
      (!Array.isArray(item.options) || item.options.some((o) => typeof o !== "string"))
    ) {
      errors.push(`${p}.options 必须为字符串数组或 null`);
    }
    if (hasOwn(item, "rubric") && item.rubric !== null && item.rubric !== undefined && typeof item.rubric !== "string") {
      errors.push(`${p}.rubric 必须为字符串或 null`);
    }
  });
  return errors;
}

export function loadProgress(dataDir, warnings = [], now = new Date()) {
  const paths = getPaths(dataDir);
  const today = getLocalToday(now);
  if (!fs.existsSync(paths.progress)) {
    return createEmptyProgress(today);
  }
  try {
    const raw = fs.readFileSync(paths.progress, "utf8");
    const parsed = JSON.parse(raw);
    const errors = validateProgressData(parsed);
    if (errors.length > 0) {
      const bakPath = backupFile(paths.progress, paths.backupsDir, now);
      const fresh = createEmptyProgress(today);
      atomicWriteJson(paths.progress, fresh);
      const msg = `检测到 progress.json 语义损坏（${errors.slice(0, 5).join("；")}${errors.length > 5 ? ` 等 ${errors.length} 项` : ""}）。已备份至 ${bakPath} 并重建空结构。`;
      logError(msg);
      warnings.push(msg);
      return fresh;
    }
    return parsed;
  } catch (err) {
    const bakPath = backupFile(paths.progress, paths.backupsDir, now);
    const fresh = createEmptyProgress(today);
    atomicWriteJson(paths.progress, fresh);
    const msg = `读取或解析 progress.json 失败（${err.message}）。已备份至 ${bakPath} 并重建空结构。`;
    logError(msg);
    warnings.push(msg);
    return fresh;
  }
}

export function loadPending(dataDir, warnings = [], now = new Date()) {
  const paths = getPaths(dataDir);
  const today = getLocalToday(now);
  if (!fs.existsSync(paths.pending)) {
    return createEmptyPending(today);
  }
  try {
    const raw = fs.readFileSync(paths.pending, "utf8");
    const parsed = JSON.parse(raw);
    const errors = validatePendingData(parsed);
    if (errors.length > 0) {
      const bakPath = backupFile(paths.pending, paths.backupsDir, now);
      const fresh = createEmptyPending(today);
      atomicWriteJson(paths.pending, fresh);
      const msg = `检测到 pending.json 语义损坏（${errors.slice(0, 5).join("；")}${errors.length > 5 ? ` 等 ${errors.length} 项` : ""}）。已备份至 ${bakPath} 并重建空结构。`;
      logError(msg);
      warnings.push(msg);
      return fresh;
    }
    return parsed;
  } catch (err) {
    const bakPath = backupFile(paths.pending, paths.backupsDir, now);
    const fresh = createEmptyPending(today);
    atomicWriteJson(paths.pending, fresh);
    const msg = `读取或解析 pending.json 失败（${err.message}）。已备份至 ${bakPath} 并重建空结构。`;
    logError(msg);
    warnings.push(msg);
    return fresh;
  }
}

// ============================================================================
// Validation: Course Graph, DAG Cycle Check & Stage Ordering
// ============================================================================

export function validateCourseGraph(rawGraph, options = {}) {
  const { normalizeStages = false } = options;
  const errors = [];
  const warnings = [];
  const stageConflicts = [];
  const stageChanges = [];

  if (!isPlainObject(rawGraph)) {
    return { valid: false, errors: ["课程图谱必须是对象"], warnings, stageConflicts, stageChanges };
  }

  let courseId;
  try {
    courseId = assertValidCourseId(rawGraph.courseId);
  } catch (err) {
    errors.push(err.message);
  }

  if (typeof rawGraph.title !== "string" || !rawGraph.title.trim()) {
    errors.push("课程 title 必须为非空字符串");
  }

  // Objectives
  if (!Array.isArray(rawGraph.objectives) || rawGraph.objectives.length === 0) {
    errors.push("objectives 必须为非空数组");
  } else {
    const objIds = new Set();
    rawGraph.objectives.forEach((obj, idx) => {
      const p = `objectives[${idx}]`;
      if (!isPlainObject(obj)) {
        errors.push(`${p} 必须为对象`);
        return;
      }
      if (typeof obj.id !== "string" || !obj.id.trim()) errors.push(`${p}.id 必填`);
      else if (objIds.has(obj.id)) errors.push(`${p}.id 重复: ${obj.id}`);
      else objIds.add(obj.id);
      if (typeof obj.text !== "string" || !obj.text.trim()) errors.push(`${p}.text 必填`);
      if (!BLOOM_LEVELS.has(obj.bloomLevel)) {
        errors.push(`${p}.bloomLevel 非法: ${JSON.stringify(obj.bloomLevel)}（允许：记忆/理解/应用/分析/评价/创造）`);
      }
      if (typeof obj.criteria !== "string" || !obj.criteria.trim()) errors.push(`${p}.criteria 必填`);
    });
  }

  // Nodes
  const nodeMap = new Map();
  let clonedNodes = [];
  if (!Array.isArray(rawGraph.nodes) || rawGraph.nodes.length === 0) {
    errors.push("nodes 必须为非空数组");
  } else {
    rawGraph.nodes.forEach((node, idx) => {
      const p = `nodes[${idx}]`;
      if (!isPlainObject(node)) {
        errors.push(`${p} 必须为对象`);
        return;
      }
      if (typeof node.id !== "string" || !node.id.trim()) {
        errors.push(`${p}.id 必填`);
      } else {
        if (courseId && (!node.id.startsWith(`${courseId}:`) || node.id.length <= courseId.length + 1)) {
          errors.push(`${p}.id "${node.id}" 必须使用 "${courseId}:<nodeId>" 命名空间`);
        }
        if (nodeMap.has(node.id)) {
          errors.push(`${p}.id 重复: "${node.id}"`);
        }
      }
      if (hasOwn(node, "canonicalKey") && node.canonicalKey !== null && node.canonicalKey !== undefined && typeof node.canonicalKey !== "string") {
        errors.push(`${p}.canonicalKey 必须为字符串或 null`);
      }
      for (const reqField of ["name", "definition", "hook", "plainSummary"]) {
        if (typeof node[reqField] !== "string" || !node[reqField].trim()) {
          errors.push(`${p}.${reqField} 必须为非空字符串`);
        }
      }
      if (!Array.isArray(node.symbolTable)) {
        errors.push(`${p}.symbolTable 必须为数组（非编程/数学类可为空数组）`);
      } else {
        node.symbolTable.forEach((sym, sIdx) => {
          if (!isPlainObject(sym) || typeof sym.symbol !== "string" || !sym.symbol.trim() || typeof sym.meaning !== "string" || !sym.meaning.trim()) {
            errors.push(`${p}.symbolTable[${sIdx}] 必须包含非空字符串 symbol 和 meaning`);
          }
        });
      }
      if (!BLOOM_LEVELS.has(node.bloomLevel)) {
        errors.push(`${p}.bloomLevel 非法: ${JSON.stringify(node.bloomLevel)}`);
      }
      if (!Number.isInteger(node.difficulty) || node.difficulty < 1 || node.difficulty > 5) {
        errors.push(`${p}.difficulty 必须为 1–5 整数`);
      }
      if (!Number.isInteger(node.stage) || node.stage < 1) {
        errors.push(`${p}.stage 必须为 >= 1 的整数`);
      }

      const cleanNode = {
        id: node.id,
        canonicalKey: node.canonicalKey ?? null,
        name: node.name,
        definition: node.definition,
        hook: node.hook,
        plainSummary: node.plainSummary,
        symbolTable: Array.isArray(node.symbolTable)
          ? node.symbolTable.map((s) => ({ symbol: s?.symbol, meaning: s?.meaning }))
          : [],
        bloomLevel: node.bloomLevel,
        difficulty: node.difficulty,
        stage: node.stage,
      };
      clonedNodes.push(cleanNode);
      if (typeof cleanNode.id === "string" && !nodeMap.has(cleanNode.id)) {
        nodeMap.set(cleanNode.id, cleanNode);
      }
    });
  }

  // Edges
  const clonedEdges = [];
  if (!Array.isArray(rawGraph.edges)) {
    errors.push("edges 必须为数组");
  } else {
    rawGraph.edges.forEach((edge, idx) => {
      const p = `edges[${idx}]`;
      if (!isPlainObject(edge)) {
        errors.push(`${p} 必须为对象`);
        return;
      }
      if (typeof edge.from !== "string" || !edge.from.trim()) errors.push(`${p}.from 必填`);
      if (typeof edge.to !== "string" || !edge.to.trim()) errors.push(`${p}.to 必填`);
      if (FORBIDDEN_EDGE_TYPES.has(edge.type)) {
        errors.push(`${p}.type 使用了禁用关系词 "${edge.type}"（禁止：相关/涉及/有关/关联）`);
      } else if (!ALLOWED_EDGE_TYPES.has(edge.type)) {
        errors.push(`${p}.type 非法: ${JSON.stringify(edge.type)}（允许：前置依赖/对比/应用/包含/因果）`);
      }
      if (typeof edge.from === "string" && nodeMap.size > 0 && !nodeMap.has(edge.from)) {
        errors.push(`${p}.from 指向不存在的节点 "${edge.from}"（悬空引用）`);
      }
      if (typeof edge.to === "string" && nodeMap.size > 0 && !nodeMap.has(edge.to)) {
        errors.push(`${p}.to 指向不存在的节点 "${edge.to}"（悬空引用）`);
      }
      if (typeof edge.from === "string" && typeof edge.to === "string" && edge.from === edge.to) {
        errors.push(`${p} 存在自环边 "${edge.from}" -> "${edge.to}"`);
      }
      clonedEdges.push({ from: edge.from, to: edge.to, type: edge.type });
    });
  }

  // DAG check on 前置依赖 edges (from = prerequisite, to = dependent)
  const prereqEdges = clonedEdges.filter(
    (e) => e.type === "前置依赖" && nodeMap.has(e.from) && nodeMap.has(e.to) && e.from !== e.to
  );

  const inDegree = new Map();
  const adj = new Map();
  const revAdj = new Map();
  for (const id of nodeMap.keys()) {
    inDegree.set(id, 0);
    adj.set(id, []);
    revAdj.set(id, []);
  }
  const seenPrereqEdge = new Set();
  for (const e of prereqEdges) {
    const key = `${e.from}=>${e.to}`;
    if (seenPrereqEdge.has(key)) continue;
    seenPrereqEdge.add(key);
    adj.get(e.from).push(e.to);
    revAdj.get(e.to).push(e.from);
    inDegree.set(e.to, inDegree.get(e.to) + 1);
  }

  const queue = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  queue.sort();

  const topoOrder = [];
  while (queue.length > 0) {
    const u = queue.shift();
    topoOrder.push(u);
    const neighbors = [...adj.get(u)].sort();
    for (const v of neighbors) {
      inDegree.set(v, inDegree.get(v) - 1);
      if (inDegree.get(v) === 0) {
        queue.push(v);
        queue.sort();
      }
    }
  }

  const hasCycle = nodeMap.size > 0 && topoOrder.length !== nodeMap.size;
  if (hasCycle) {
    const cycleNodes = [...nodeMap.keys()].filter((id) => !topoOrder.includes(id)).sort();
    errors.push(`前置依赖边存在环路（非 DAG），涉及节点: ${cycleNodes.join(", ")}`);
  }

  // Stage ordering constraint: from.stage <= to.stage for 前置依赖
  if (!hasCycle && nodeMap.size > 0) {
    for (const e of prereqEdges) {
      const fromNode = nodeMap.get(e.from);
      const toNode = nodeMap.get(e.to);
      if (Number.isInteger(fromNode.stage) && Number.isInteger(toNode.stage) && fromNode.stage > toNode.stage) {
        stageConflicts.push({
          from: e.from,
          fromStage: fromNode.stage,
          to: e.to,
          toStage: toNode.stage,
          type: e.type,
        });
      }
    }

    if (stageConflicts.length > 0) {
      if (normalizeStages) {
        // Assign topological layers so from.stage < to.stage (strictly satisfies <=)
        const level = new Map();
        for (const id of topoOrder) {
          const prereqs = revAdj.get(id);
          if (prereqs.length === 0) {
            level.set(id, 1);
          } else {
            let maxPrev = 0;
            for (const p of prereqs) maxPrev = Math.max(maxPrev, level.get(p) || 1);
            level.set(id, maxPrev + 1);
          }
        }
        for (const node of clonedNodes) {
          const newStage = level.get(node.id);
          if (Number.isInteger(newStage) && node.stage !== newStage) {
            stageChanges.push({ nodeId: node.id, oldStage: node.stage, newStage });
            node.stage = newStage;
          }
        }
        warnings.push(
          `检测到 ${stageConflicts.length} 条 stage 倒挂前置边，已按 normalizeStages=true 依据拓扑顺序重排 ${stageChanges.length} 个节点的 stage。`
        );
      } else {
        const desc = stageConflicts
          .map((c) => `${c.from}(stage ${c.fromStage}) -> ${c.to}(stage ${c.toStage})`)
          .join("; ");
        errors.push(
          `前置依赖违反 from.stage <= to.stage 约束（共 ${stageConflicts.length} 条冲突边）: ${desc}。请修正 stage 或传入 normalizeStages: true。`
        );
      }
    }
  }

  // Optional sanity warnings for graph metadata
  if (rawGraph.schemaVersion !== undefined && rawGraph.schemaVersion !== 1) {
    errors.push(`schemaVersion 必须为 1，实际为 ${JSON.stringify(rawGraph.schemaVersion)}`);
  }
  if (rawGraph.createdAt !== undefined && !isValidDateString(rawGraph.createdAt)) {
    errors.push(`createdAt 非法: ${JSON.stringify(rawGraph.createdAt)}`);
  }
  if (rawGraph.updatedAt !== undefined && !isValidDateString(rawGraph.updatedAt)) {
    errors.push(`updatedAt 非法: ${JSON.stringify(rawGraph.updatedAt)}`);
  }

  const normalizedGraph = {
    schemaVersion: 1,
    courseId,
    title: typeof rawGraph.title === "string" ? rawGraph.title.trim() : rawGraph.title,
    createdAt: rawGraph.createdAt,
    updatedAt: rawGraph.updatedAt,
    objectives: Array.isArray(rawGraph.objectives)
      ? rawGraph.objectives.map((o) => ({
          id: o?.id,
          text: o?.text,
          bloomLevel: o?.bloomLevel,
          criteria: o?.criteria,
        }))
      : [],
    nodes: clonedNodes,
    edges: clonedEdges,
  };

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    stageConflicts,
    stageChanges,
    graph: normalizedGraph,
  };
}

/**
 * Load a course graph strictly read-only. NEVER auto-rebuilds corrupted course files.
 */
export function loadCourseGraph(dataDir, courseId) {
  const safeId = assertValidCourseId(courseId);
  const paths = getPaths(dataDir);
  const coursePath = resolveSafeFile(paths.coursesDir, `${safeId}.json`);
  if (!fs.existsSync(coursePath)) {
    throw new Error(`课程 "${safeId}" 不存在（未找到 ${coursePath}）。`);
  }
  let parsed;
  try {
    const raw = fs.readFileSync(coursePath, "utf8");
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `课程图谱文件损坏且无法解析（已保留原文件，严禁自动重建）: ${coursePath}。错误: ${err.message}。请人工排查或从 ${paths.backupsDir} 恢复备份。`
    );
  }
  const check = validateCourseGraph(parsed, { normalizeStages: false });
  if (!check.valid) {
    throw new Error(
      `课程图谱语义校验失败（已保留原文件，严禁自动重建）: ${coursePath}。问题: ${check.errors.join("；")}。请人工排查或从 ${paths.backupsDir} 恢复备份。`
    );
  }
  if (parsed.courseId !== safeId) {
    throw new Error(
      `课程文件内部 courseId ("${parsed.courseId}") 与文件名 ("${safeId}") 不一致（已保留原文件）。`
    );
  }
  return check.graph;
}

// ============================================================================
// Graph Status & SM-2 Computation Helpers
// ============================================================================

export function computeSm2Update(prevItem, q, today) {
  if (!Number.isInteger(q) || q < 1 || q > 5) {
    throw new Error(`SM-2 评分 q 必须为 1–5 整数，实际为 ${JSON.stringify(q)}`);
  }
  const base = prevItem || {
    repetitions: 0,
    easeFactor: 2.5,
    intervalDays: 0,
    lastReviewedAt: null,
    nextReviewAt: null,
    lastQuality: null,
    totalAttempts: 0,
    medal: "none",
  };

  const prevEF = base.easeFactor;
  const prevN = base.repetitions;
  const prevInterval = base.intervalDays;
  const prevMedal = base.medal;

  const delta = 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02);
  const nextEF = Math.max(1.3, round2(prevEF + delta));

  let nextN;
  let nextInterval;
  if (q >= 3) {
    nextN = prevN + 1;
    if (nextN === 1) {
      nextInterval = 1;
    } else if (nextN === 2) {
      nextInterval = 6;
    } else {
      nextInterval = Math.round(prevInterval * nextEF);
    }
  } else {
    nextN = 0;
    nextInterval = 1;
  }

  const nextReviewAt = addLocalDays(today, nextInterval);

  let candidateMedal = "none";
  if (nextN >= 3) candidateMedal = "gold";
  else if (nextN >= 2) candidateMedal = "silver";
  else if (q >= 3) candidateMedal = "bronze";

  const nextMedal = MEDAL_RANK[candidateMedal] > MEDAL_RANK[prevMedal] ? candidateMedal : prevMedal;

  return {
    nextItem: {
      repetitions: nextN,
      easeFactor: nextEF,
      intervalDays: nextInterval,
      lastReviewedAt: today,
      nextReviewAt,
      lastQuality: q,
      totalAttempts: base.totalAttempts + 1,
      medal: nextMedal,
    },
    delta: {
      prevEF,
      nextEF,
      efChange: round2(nextEF - prevEF),
      prevN,
      nextN,
      prevInterval,
      intervalDays: nextInterval,
      nextReviewAt,
      prevMedal,
      nextMedal,
      medalUpgraded: nextMedal !== prevMedal,
    },
  };
}

function buildPrereqIndex(graph) {
  const prereqsByNode = new Map();
  const dependentsByNode = new Map();
  for (const node of graph.nodes) {
    prereqsByNode.set(node.id, []);
    dependentsByNode.set(node.id, []);
  }
  for (const edge of graph.edges) {
    if (edge.type === "前置依赖") {
      if (prereqsByNode.has(edge.to)) prereqsByNode.get(edge.to).push(edge.from);
      if (dependentsByNode.has(edge.from)) dependentsByNode.get(edge.from).push(edge.to);
    }
  }
  return { prereqsByNode, dependentsByNode };
}

function evaluateNodeState(node, progressItems, prereqsByNode, today) {
  const record = hasOwn(progressItems, node.id) ? progressItems[node.id] : null;
  const prereqs = prereqsByNode.get(node.id) || [];
  const blockingPrereqs = prereqs.filter((pid) => {
    const pRec = hasOwn(progressItems, pid) ? progressItems[pid] : null;
    return !pRec || pRec.medal === "none";
  });
  const unlocked = blockingPrereqs.length === 0;
  const attempted = Boolean(record && record.totalAttempts > 0);
  const due = Boolean(record && record.nextReviewAt && record.nextReviewAt <= today);
  const overdueDays =
    record && record.nextReviewAt ? Math.max(0, diffLocalDays(today, record.nextReviewAt)) : 0;
  const backlogThreshold = record ? Math.max(7, record.intervalDays) : 7;
  const isBacklog = Boolean(
    record && record.nextReviewAt && diffLocalDays(today, record.nextReviewAt) >= backlogThreshold
  );
  const isWeak = Boolean(record && attempted && (record.easeFactor < 2.0 || record.repetitions === 0));
  const isMasteredNotDue = Boolean(
    record && record.repetitions >= 3 && record.nextReviewAt && record.nextReviewAt > today
  );

  // Display priority status
  let status;
  if (!attempted && !unlocked) status = "locked";
  else if (!attempted && unlocked) status = "available";
  else if (isBacklog) status = "backlog";
  else if (due) status = "due";
  else if (isWeak) status = "weak";
  else status = "in_progress";

  return {
    node,
    record,
    prereqs,
    blockingPrereqs,
    unlocked,
    attempted,
    due,
    overdueDays,
    backlogThreshold,
    isBacklog,
    isWeak,
    isMasteredNotDue,
    medal: record ? record.medal : "none",
    status,
  };
}

function summarizeCourse(graph, progress, pending, today) {
  const { prereqsByNode } = buildPrereqIndex(graph);
  const validNodeIds = new Set(graph.nodes.map((n) => n.id));
  const orphanProgressKeys = Object.keys(progress.items).filter(
    (k) => k.startsWith(`${graph.courseId}:`) && !validNodeIds.has(k)
  );

  const medalDistribution = { none: 0, bronze: 0, silver: 0, gold: 0 };
  const statusDistribution = {
    locked: 0,
    available: 0,
    due: 0,
    backlog: 0,
    weak: 0,
    in_progress: 0,
  };

  let unlockedCount = 0;
  let dueCount = 0;
  let backlogCount = 0;
  let weakCount = 0;
  let attemptedCount = 0;

  const dueNodes = [];
  const backlogNodes = [];
  const availableNodes = [];

  for (const node of graph.nodes) {
    const st = evaluateNodeState(node, progress.items, prereqsByNode, today);
    medalDistribution[st.medal] += 1;
    statusDistribution[st.status] += 1;
    if (st.unlocked) unlockedCount += 1;
    if (st.attempted) attemptedCount += 1;
    if (st.due) {
      dueCount += 1;
      dueNodes.push({
        nodeId: node.id,
        name: node.name,
        stage: node.stage,
        nextReviewAt: st.record.nextReviewAt,
        overdueDays: st.overdueDays,
        easeFactor: st.record.easeFactor,
        repetitions: st.record.repetitions,
        isBacklog: st.isBacklog,
      });
    }
    if (st.isBacklog) {
      backlogCount += 1;
      backlogNodes.push({
        nodeId: node.id,
        name: node.name,
        nextReviewAt: st.record.nextReviewAt,
        overdueDays: st.overdueDays,
        thresholdDays: st.backlogThreshold,
      });
    }
    if (st.isWeak) weakCount += 1;
    if (!st.attempted && st.unlocked) {
      availableNodes.push({
        nodeId: node.id,
        name: node.name,
        stage: node.stage,
        difficulty: node.difficulty,
      });
    }
  }

  const openPendingCount = pending.items.filter(
    (p) => p.courseId === graph.courseId && p.status === "open"
  ).length;

  return {
    courseId: graph.courseId,
    title: graph.title,
    asOfDate: today,
    totalNodes: graph.nodes.length,
    totalEdges: graph.edges.length,
    attemptedNodes: attemptedCount,
    unlockedNodes: unlockedCount,
    availableNewNodes: availableNodes.length,
    dueCount,
    backlogCount,
    weakCount,
    medalDistribution,
    statusDistribution,
    openPendingCount,
    orphanProgressCount: orphanProgressKeys.length,
    backlogReminder:
      backlogCount > 0
        ? `只读提醒：有 ${backlogCount} 个知识点逾期达到或超过 max(7, intervalDays)，未提交作答前不会修改任何掌握度。`
        : null,
    dueNodes,
    backlogNodes,
    availableNodes,
  };
}

// ============================================================================
// Single-File Offline HTML Talent Tree Renderer
// ============================================================================

function buildTalentTreeHtml(payload) {
  const safeJson = escapeJsonForHtml(payload);

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtmlText(payload.course.title)} — 离线交互天赋树</title>
<style>
  :root {
    --bg: #0f172a;
    --panel: #1e293b;
    --panel-2: #243247;
    --border: #334155;
    --text: #f1f5f9;
    --muted: #94a3b8;
    --accent: #38bdf8;
    --locked: #475569;
    --locked-bg: #1e293b;
    --available: #38bdf8;
    --available-bg: #0c2c44;
    --progress: #34d399;
    --progress-bg: #063026;
    --due: #fbbf24;
    --due-bg: #3b2a06;
    --backlog: #f87171;
    --backlog-bg: #3f1215;
    --weak: #fb923c;
    --weak-bg: #3f1f0a;
    --bronze: #cd7f32;
    --silver: #cbd5e1;
    --gold: #facc15;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    overflow: hidden;
  }
  .app {
    display: flex;
    flex-direction: column;
    height: 100vh;
    width: 100vw;
  }
  .topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 14px;
    padding: 10px 16px;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
    z-index: 20;
  }
  .brand {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin-right: 8px;
  }
  .brand h1 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    letter-spacing: 0.2px;
  }
  .brand .meta {
    font-size: 12px;
    color: var(--muted);
  }
  .stats {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .stat-pill {
    font-size: 12px;
    padding: 3px 9px;
    border-radius: 999px;
    background: var(--panel-2);
    border: 1px solid var(--border);
    white-space: nowrap;
  }
  .stat-pill.warn { border-color: var(--due); color: var(--due); }
  .stat-pill.danger { border-color: var(--backlog); color: var(--backlog); }
  .stat-pill.ok { border-color: var(--progress); color: var(--progress); }
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 16px;
    background: #162032;
    border-bottom: 1px solid var(--border);
    z-index: 15;
  }
  .controls input[type="search"],
  .controls select,
  .controls button,
  .drawer button {
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 5px 9px;
    font-size: 12px;
    outline: none;
  }
  .controls input[type="search"] { width: 210px; }
  .controls input[type="search"]:focus,
  .controls select:focus { border-color: var(--accent); }
  .controls button,
  .drawer button {
    cursor: pointer;
  }
  .controls button:hover,
  .drawer button:hover {
    border-color: var(--accent);
    background: var(--panel-2);
  }
  .toggle-label {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    color: var(--muted);
    cursor: pointer;
    user-select: none;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-left: auto;
    font-size: 11px;
    color: var(--muted);
  }
  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    display: inline-block;
  }
  .workspace {
    flex: 1;
    display: flex;
    position: relative;
    overflow: hidden;
  }
  .canvas-wrap {
    flex: 1;
    position: relative;
    overflow: hidden;
    cursor: grab;
    background-image: radial-gradient(#1e293b 1px, transparent 1px);
    background-size: 24px 24px;
  }
  .canvas-wrap.dragging { cursor: grabbing; }
  svg#graph-svg {
    width: 100%;
    height: 100%;
    display: block;
    user-select: none;
  }
  .stage-header-bg {
    fill: rgba(30, 41, 59, 0.72);
    stroke: #334155;
    stroke-width: 1;
  }
  .stage-header-text {
    fill: #e2e8f0;
    font-size: 13px;
    font-weight: 700;
    text-anchor: middle;
  }
  .edge-path {
    fill: none;
    transition: opacity 0.16s ease, stroke-width 0.16s ease;
  }
  .edge-prereq { stroke: #64748b; stroke-width: 2; }
  .edge-secondary { stroke: #818cf8; stroke-width: 1.4; stroke-dasharray: 5 4; }
  .edge-dim { opacity: 0.12; }
  .edge-highlight-in { stroke: #38bdf8; stroke-width: 3; opacity: 1; }
  .edge-highlight-out { stroke: #34d399; stroke-width: 3; opacity: 1; }
  .node-group {
    cursor: pointer;
    transition: opacity 0.16s ease;
  }
  .node-group.node-dim { opacity: 0.2; }
  .node-group.node-filtered-out { opacity: 0.1; }
  .node-card {
    rx: 10;
    ry: 10;
    stroke-width: 2;
  }
  .node-selected .node-card {
    stroke-width: 3.5;
    filter: drop-shadow(0 0 8px rgba(56, 189, 248, 0.45));
  }
  .node-highlight-in .node-card {
    stroke: #38bdf8;
    stroke-width: 3;
  }
  .node-highlight-out .node-card {
    stroke: #34d399;
    stroke-width: 3;
  }
  .node-title {
    fill: #f8fafc;
    font-size: 12.5px;
    font-weight: 600;
  }
  .node-sub {
    fill: #cbd5e1;
    font-size: 10.5px;
  }
  .node-status-label {
    font-size: 10px;
    font-weight: 600;
  }
  .drawer {
    width: 370px;
    max-width: 46vw;
    background: var(--panel);
    border-left: 1px solid var(--border);
    padding: 14px 16px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
    z-index: 12;
  }
  .drawer.hidden { display: none; }
  .drawer-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    border-bottom: 1px solid var(--border);
    padding-bottom: 10px;
  }
  .drawer-title { margin: 0; font-size: 16px; font-weight: 700; }
  .drawer-id { font-size: 11px; color: var(--muted); font-family: ui-monospace, monospace; margin-top: 2px; }
  .badge-row { display: flex; flex-wrap: wrap; gap: 6px; }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    border: 1px solid var(--border);
    background: var(--panel-2);
  }
  .section {
    background: #162032;
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 9px 11px;
  }
  .section h3 {
    margin: 0 0 6px 0;
    font-size: 12px;
    color: var(--accent);
    font-weight: 700;
  }
  .section p {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .kv-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px 10px;
    font-size: 12px;
  }
  .kv-item span.k { color: var(--muted); margin-right: 4px; }
  table.sym-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }
  table.sym-table th, table.sym-table td {
    border-bottom: 1px solid var(--border);
    padding: 4px 6px;
    text-align: left;
    vertical-align: top;
  }
  table.sym-table th { color: var(--muted); font-weight: 600; }
  .link-chip {
    display: inline-block;
    margin: 2px 4px 2px 0;
    padding: 2px 7px;
    border-radius: 5px;
    font-size: 11.5px;
    border: 1px solid var(--border);
    background: var(--panel-2);
    color: var(--text);
    cursor: pointer;
  }
  .link-chip:hover { border-color: var(--accent); }
  .copy-btn {
    width: 100%;
    padding: 8px 12px;
    background: #0284c7 !important;
    border-color: #38bdf8 !important;
    color: #fff !important;
    font-weight: 600;
  }
  .copy-feedback {
    font-size: 11.5px;
    color: var(--progress);
    margin-top: 5px;
    min-height: 16px;
  }
  .copy-fallback {
    width: 100%;
    min-height: 68px;
    margin-top: 6px;
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 6px;
    font-size: 11.5px;
  }
  .hint-bar {
    position: absolute;
    left: 14px;
    bottom: 12px;
    background: rgba(15, 23, 42, 0.85);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 4px 9px;
    font-size: 11px;
    color: var(--muted);
    pointer-events: none;
  }
  .pending-box {
    border-color: var(--due);
    background: rgba(251, 191, 36, 0.08);
  }
</style>
</head>
<body>
<div class="app">
  <header class="topbar">
    <div class="brand">
      <h1 id="course-title"></h1>
      <span class="meta" id="course-meta"></span>
    </div>
    <div class="stats" id="summary-stats"></div>
  </header>

  <div class="controls">
    <input id="search-input" type="search" placeholder="搜索节点名称、定义或 hook..." />
    <select id="stage-filter"><option value="all">全部阶段</option></select>
    <select id="status-filter">
      <option value="all">全部状态</option>
      <option value="locked">未解锁</option>
      <option value="available">可学习</option>
      <option value="in_progress">推进中</option>
      <option value="due">待复习</option>
      <option value="weak">薄弱</option>
      <option value="backlog">逾期积压</option>
    </select>
    <label class="toggle-label">
      <input id="toggle-secondary" type="checkbox" />
      显示次要关系边
    </label>
    <button id="btn-zoom-in" type="button">放大 +</button>
    <button id="btn-zoom-out" type="button">缩小 −</button>
    <button id="btn-reset" type="button">重置视图</button>
    <div class="legend">
      <span class="legend-item"><span class="dot" style="background:var(--locked)"></span>🔒未解锁</span>
      <span class="legend-item"><span class="dot" style="background:var(--available)"></span>○可学习</span>
      <span class="legend-item"><span class="dot" style="background:var(--progress)"></span>▸推进中</span>
      <span class="legend-item"><span class="dot" style="background:var(--due)"></span>⏰待复习</span>
      <span class="legend-item"><span class="dot" style="background:var(--weak)"></span>⚠薄弱</span>
      <span class="legend-item"><span class="dot" style="background:var(--backlog)"></span>🔥积压</span>
    </div>
  </div>

  <main class="workspace">
    <div class="canvas-wrap" id="canvas-wrap">
      <svg id="graph-svg" role="img" aria-label="课程知识图谱交互天赋树"></svg>
      <div class="hint-bar">拖拽平移 · 滚轮缩放 · 点击节点高亮直接前置(蓝)/后续(绿)并查看详情</div>
    </div>
    <aside class="drawer hidden" id="detail-drawer">
      <div class="drawer-head">
        <div>
          <h2 class="drawer-title" id="d-title"></h2>
          <div class="drawer-id" id="d-id"></div>
        </div>
        <button id="d-close" type="button">关闭</button>
      </div>
      <div class="badge-row" id="d-badges"></div>
      <div class="section" id="d-hook-sec"><h3>一句话钩子（Hook）</h3><p id="d-hook"></p></div>
      <div class="section"><h3>大白话版</h3><p id="d-plain"></p></div>
      <div class="section"><h3>核心定义</h3><p id="d-def"></p></div>
      <div class="section" id="d-sym-sec">
        <h3>符号 / 术语速查</h3>
        <table class="sym-table">
          <thead><tr><th>符号/术语</th><th>含义</th></tr></thead>
          <tbody id="d-sym-body"></tbody>
        </table>
      </div>
      <div class="section">
        <h3>SM-2 与掌握状态</h3>
        <div class="kv-grid" id="d-sm2-grid"></div>
      </div>
      <div class="section hidden pending-box" id="d-pending-sec">
        <h3>关联未答题</h3>
        <div id="d-pending-list"></div>
      </div>
      <div class="section">
        <h3>直接前置 / 直接后续</h3>
        <div id="d-relations"></div>
      </div>
      <div class="section">
        <h3>快速学习 / 复习提示词</h3>
        <button id="d-copy-btn" class="copy-btn" type="button">一键复制提示词</button>
        <div id="d-copy-feedback" class="copy-feedback"></div>
        <textarea id="d-copy-fallback" class="copy-fallback hidden" readonly></textarea>
      </div>
    </aside>
  </main>
</div>

<script id="talent-tree-data" type="application/json">${safeJson}</script>
<script>
(function () {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const dataEl = document.getElementById("talent-tree-data");
  const DATA = JSON.parse(dataEl.textContent);

  const STATUS_META = {
    locked: { label: "未解锁", icon: "🔒", fill: "#1e293b", stroke: "#475569", text: "#94a3b8" },
    available: { label: "可学习", icon: "○", fill: "#0c2c44", stroke: "#38bdf8", text: "#7dd3fc" },
    in_progress: { label: "推进中", icon: "▸", fill: "#063026", stroke: "#34d399", text: "#6ee7b7" },
    due: { label: "待复习", icon: "⏰", fill: "#3b2a06", stroke: "#fbbf24", text: "#fcd34d" },
    weak: { label: "薄弱", icon: "⚠", fill: "#3f1f0a", stroke: "#fb923c", text: "#fdba74" },
    backlog: { label: "逾期积压", icon: "🔥", fill: "#3f1215", stroke: "#f87171", text: "#fca5a5" }
  };

  const MEDAL_META = {
    none: { label: "无奖牌", icon: "—", color: "#64748b" },
    bronze: { label: "铜牌", icon: "🥉", color: "#cd7f32" },
    silver: { label: "银牌", icon: "🥈", color: "#cbd5e1" },
    gold: { label: "金牌", icon: "🥇", color: "#facc15" }
  };

  const NODE_W = 210;
  const NODE_H = 74;
  const COL_GAP = 78;
  const ROW_GAP = 26;
  const PAD_X = 48;
  const PAD_TOP = 72;

  const nodesById = new Map();
  DATA.nodes.forEach((n) => nodesById.set(n.id, n));

  const incomingPrereq = new Map();
  const outgoingPrereq = new Map();
  DATA.nodes.forEach((n) => {
    incomingPrereq.set(n.id, []);
    outgoingPrereq.set(n.id, []);
  });
  DATA.edges.forEach((e) => {
    if (e.type === "前置依赖") {
      if (incomingPrereq.has(e.to)) incomingPrereq.get(e.to).push(e.from);
      if (outgoingPrereq.has(e.from)) outgoingPrereq.get(e.from).push(e.to);
    }
  });

  // Header & stats
  document.getElementById("course-title").textContent = DATA.course.title;
  document.getElementById("course-meta").textContent =
    DATA.course.courseId + " · 统计日期 " + DATA.summary.asOfDate;

  const statsEl = document.getElementById("summary-stats");
  function addPill(text, cls) {
    const span = document.createElement("span");
    span.className = "stat-pill" + (cls ? " " + cls : "");
    span.textContent = text;
    statsEl.appendChild(span);
  }
  addPill("进度 " + DATA.summary.attemptedNodes + "/" + DATA.summary.totalNodes, "ok");
  addPill("可学 " + DATA.summary.availableNewNodes, "");
  addPill("到期 " + DATA.summary.dueCount, DATA.summary.dueCount > 0 ? "warn" : "");
  addPill("积压 " + DATA.summary.backlogCount, DATA.summary.backlogCount > 0 ? "danger" : "");
  addPill("待答题 " + DATA.summary.openPendingCount, DATA.summary.openPendingCount > 0 ? "warn" : "");
  addPill(
    "奖牌 金" + DATA.summary.medalDistribution.gold +
    " 银" + DATA.summary.medalDistribution.silver +
    " 铜" + DATA.summary.medalDistribution.bronze,
    ""
  );

  // Stage grouping
  const stages = Array.from(new Set(DATA.nodes.map((n) => n.stage))).sort((a, b) => a - b);
  const stageFilter = document.getElementById("stage-filter");
  stages.forEach((st) => {
    const opt = document.createElement("option");
    opt.value = String(st);
    opt.textContent = "阶段 " + st;
    stageFilter.appendChild(opt);
  });

  const nodesByStage = new Map();
  stages.forEach((st) => {
    const list = DATA.nodes
      .filter((n) => n.stage === st)
      .sort((a, b) => a.difficulty - b.difficulty || a.id.localeCompare(b.id));
    nodesByStage.set(st, list);
  });

  const posById = new Map();
  let maxStageRows = 0;
  stages.forEach((st, colIdx) => {
    const list = nodesByStage.get(st);
    maxStageRows = Math.max(maxStageRows, list.length);
    const x = PAD_X + colIdx * (NODE_W + COL_GAP);
    list.forEach((n, rowIdx) => {
      const y = PAD_TOP + rowIdx * (NODE_H + ROW_GAP);
      posById.set(n.id, { x, y });
    });
  });

  const totalWidth = PAD_X * 2 + Math.max(1, stages.length) * NODE_W + Math.max(0, stages.length - 1) * COL_GAP;
  const totalHeight = PAD_TOP + 60 + Math.max(1, maxStageRows) * NODE_H + Math.max(0, maxStageRows - 1) * ROW_GAP;

  // Build SVG
  const svg = document.getElementById("graph-svg");
  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach((k) => el.setAttribute(k, String(attrs[k])));
    }
    return el;
  }

  const defs = svgEl("defs");
  function addMarker(id, color) {
    const m = svgEl("marker", {
      id, viewBox: "0 0 10 10", refX: "9", refY: "5",
      markerWidth: "6.5", markerHeight: "6.5", orient: "auto-start-reverse"
    });
    m.appendChild(svgEl("path", { d: "M 0 0 L 10 5 L 0 10 z", fill: color }));
    defs.appendChild(m);
  }
  addMarker("arrow-prereq", "#64748b");
  addMarker("arrow-sec", "#818cf8");
  addMarker("arrow-in", "#38bdf8");
  addMarker("arrow-out", "#34d399");
  svg.appendChild(defs);

  const viewport = svgEl("g", { id: "viewport" });
  const stageLayer = svgEl("g");
  const edgeLayer = svgEl("g");
  const nodeLayer = svgEl("g");
  viewport.appendChild(stageLayer);
  viewport.appendChild(edgeLayer);
  viewport.appendChild(nodeLayer);
  svg.appendChild(viewport);

  // Stage column headers
  stages.forEach((st, colIdx) => {
    const x = PAD_X + colIdx * (NODE_W + COL_GAP);
    stageLayer.appendChild(svgEl("rect", {
      x, y: 20, width: NODE_W, height: 34, rx: 8, ry: 8, class: "stage-header-bg"
    }));
    const t = svgEl("text", { x: x + NODE_W / 2, y: 42, class: "stage-header-text" });
    t.textContent = "阶段 " + st + " (" + nodesByStage.get(st).length + ")";
    stageLayer.appendChild(t);
  });

  // Edges
  const edgeEls = [];
  DATA.edges.forEach((e) => {
    const p1 = posById.get(e.from);
    const p2 = posById.get(e.to);
    if (!p1 || !p2) return;
    const isPrereq = e.type === "前置依赖";
    let d;
    if (p1.x === p2.x) {
      // Same stage vertical curve bowed slightly left
      const sx = p1.x + 18;
      const sy = p1.y + NODE_H;
      const tx = p2.x + 18;
      const ty = p2.y;
      if (p2.y > p1.y) {
        d = "M " + sx + " " + sy + " C " + (sx - 28) + " " + (sy + 14) + ", " + (tx - 28) + " " + (ty - 14) + ", " + tx + " " + ty;
      } else {
        d = "M " + sx + " " + p1.y + " C " + (sx - 44) + " " + (p1.y - 16) + ", " + (tx - 44) + " " + (p2.y + NODE_H + 16) + ", " + tx + " " + (p2.y + NODE_H);
      }
    } else if (p2.x > p1.x) {
      const sx = p1.x + NODE_W;
      const sy = p1.y + NODE_H / 2;
      const tx = p2.x;
      const ty = p2.y + NODE_H / 2;
      const cx = (sx + tx) / 2;
      d = "M " + sx + " " + sy + " C " + cx + " " + sy + ", " + cx + " " + ty + ", " + tx + " " + ty;
    } else {
      const sx = p1.x;
      const sy = p1.y + NODE_H / 2;
      const tx = p2.x + NODE_W;
      const ty = p2.y + NODE_H / 2;
      const cx = (sx + tx) / 2;
      d = "M " + sx + " " + sy + " C " + cx + " " + sy + ", " + cx + " " + ty + ", " + tx + " " + ty;
    }

    const pathEl = svgEl("path", {
      d,
      class: "edge-path " + (isPrereq ? "edge-prereq" : "edge-secondary"),
      "marker-end": isPrereq ? "url(#arrow-prereq)" : "url(#arrow-sec)"
    });
    const titleEl = svgEl("title");
    titleEl.textContent = e.from + " --[" + e.type + "]--> " + e.to;
    pathEl.appendChild(titleEl);
    if (!isPrereq) pathEl.style.display = "none";
    edgeLayer.appendChild(pathEl);
    edgeEls.push({ edge: e, isPrereq, el: pathEl });
  });

  // Nodes
  const nodeGroupEls = new Map();
  DATA.nodes.forEach((n) => {
    const pos = posById.get(n.id);
    const meta = STATUS_META[n.status] || STATUS_META.available;
    const medal = MEDAL_META[n.medal] || MEDAL_META.none;
    const g = svgEl("g", {
      class: "node-group",
      transform: "translate(" + pos.x + ", " + pos.y + ")",
      tabindex: "0",
      role: "button",
      "aria-label": n.name + " " + meta.label
    });

    g.appendChild(svgEl("rect", {
      width: NODE_W,
      height: NODE_H,
      class: "node-card",
      fill: meta.fill,
      stroke: meta.stroke
    }));

    // Title (truncated nicely for SVG card)
    const displayName = n.name.length > 13 ? n.name.slice(0, 12) + "…" : n.name;
    const titleEl = svgEl("text", { x: 12, y: 24, class: "node-title" });
    titleEl.textContent = meta.icon + " " + displayName;
    g.appendChild(titleEl);

    // Medal badge (independent)
    if (n.medal !== "none") {
      const mEl = svgEl("text", { x: NODE_W - 12, y: 24, "text-anchor": "end", "font-size": "13" });
      mEl.textContent = medal.icon;
      g.appendChild(mEl);
    }

    // Sub line
    const subEl = svgEl("text", { x: 12, y: 44, class: "node-sub" });
    subEl.textContent = n.bloomLevel + " · 难度" + n.difficulty + (n.pendingCount > 0 ? " · 待答" + n.pendingCount : "");
    g.appendChild(subEl);

    // Status label
    const stEl = svgEl("text", { x: 12, y: 62, class: "node-status-label", fill: meta.text });
    const nextTxt = n.progress && n.progress.nextReviewAt ? " · 下次 " + n.progress.nextReviewAt : "";
    stEl.textContent = meta.label + nextTxt;
    g.appendChild(stEl);

    g.addEventListener("click", (ev) => {
      ev.stopPropagation();
      selectNode(n.id);
    });
    g.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        selectNode(n.id);
      }
    });

    nodeLayer.appendChild(g);
    nodeGroupEls.set(n.id, g);
  });

  // Pan & Zoom state
  const canvasWrap = document.getElementById("canvas-wrap");
  let view = { tx: 16, ty: 16, scale: 1 };
  let isDragging = false;
  let dragStart = { x: 0, y: 0, tx: 0, ty: 0 };

  function applyTransform() {
    viewport.setAttribute(
      "transform",
      "translate(" + view.tx + ", " + view.ty + ") scale(" + view.scale + ")"
    );
  }

  function resetView() {
    const rect = canvasWrap.getBoundingClientRect();
    const sx = (rect.width - 24) / Math.max(1, totalWidth);
    const sy = (rect.height - 24) / Math.max(1, totalHeight);
    view.scale = Math.max(0.35, Math.min(1.05, Math.min(sx, sy)));
    view.tx = Math.max(12, (rect.width - totalWidth * view.scale) / 2);
    view.ty = 12;
    applyTransform();
  }

  canvasWrap.addEventListener("mousedown", (ev) => {
    if (ev.button !== 0) return;
    isDragging = true;
    dragStart = { x: ev.clientX, y: ev.clientY, tx: view.tx, ty: view.ty };
    canvasWrap.classList.add("dragging");
  });
  window.addEventListener("mousemove", (ev) => {
    if (!isDragging) return;
    view.tx = dragStart.tx + (ev.clientX - dragStart.x);
    view.ty = dragStart.ty + (ev.clientY - dragStart.y);
    applyTransform();
  });
  window.addEventListener("mouseup", () => {
    isDragging = false;
    canvasWrap.classList.remove("dragging");
  });
  canvasWrap.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const rect = canvasWrap.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
    const nextScale = Math.max(0.25, Math.min(2.6, view.scale * factor));
    const ratio = nextScale / view.scale;
    view.tx = mx - (mx - view.tx) * ratio;
    view.ty = my - (my - view.ty) * ratio;
    view.scale = nextScale;
    applyTransform();
  }, { passive: false });

  svg.addEventListener("click", () => {
    clearSelection();
  });

  document.getElementById("btn-zoom-in").addEventListener("click", () => {
    view.scale = Math.min(2.6, view.scale * 1.15);
    applyTransform();
  });
  document.getElementById("btn-zoom-out").addEventListener("click", () => {
    view.scale = Math.max(0.25, view.scale / 1.15);
    applyTransform();
  });
  document.getElementById("btn-reset").addEventListener("click", resetView);

  // Filters & Secondary Edge toggle
  const searchInput = document.getElementById("search-input");
  const statusFilter = document.getElementById("status-filter");
  const toggleSecondary = document.getElementById("toggle-secondary");

  function applyFilters() {
    const q = searchInput.value.trim().toLowerCase();
    const stFilter = stageFilter.value;
    const statusVal = statusFilter.value;
    const showSec = toggleSecondary.checked;

    DATA.nodes.forEach((n) => {
      const g = nodeGroupEls.get(n.id);
      const matchStage = stFilter === "all" || String(n.stage) === stFilter;
      const matchStatus = statusVal === "all" || n.status === statusVal;
      const hay = (n.id + " " + n.name + " " + n.definition + " " + n.hook + " " + n.plainSummary).toLowerCase();
      const matchQuery = !q || hay.includes(q);
      g.classList.toggle("node-filtered-out", !(matchStage && matchStatus && matchQuery));
    });

    edgeEls.forEach(({ isPrereq, el }) => {
      if (!isPrereq) el.style.display = showSec ? "" : "none";
    });
  }

  searchInput.addEventListener("input", applyFilters);
  stageFilter.addEventListener("change", applyFilters);
  statusFilter.addEventListener("change", applyFilters);
  toggleSecondary.addEventListener("change", applyFilters);

  // Selection, highlighting & Detail Drawer
  const drawer = document.getElementById("detail-drawer");
  const copyFeedback = document.getElementById("d-copy-feedback");
  const copyFallback = document.getElementById("d-copy-fallback");
  let selectedId = null;

  function buildNodePrompt(n) {
    const verb = n.status === "due" || n.status === "backlog" || n.status === "weak" ? "复习" : "学习";
    return "请带我" + verb + "课程「" + DATA.course.title + "」（" + DATA.course.courseId + "）中的知识点「" + n.name + "」（" + n.id + "）：先用 hook 和大白话讲透，再给一个最小示例、常见误解和 1 道自检题。";
  }

  function clearSelection() {
    selectedId = null;
    drawer.classList.add("hidden");
    nodeGroupEls.forEach((g) => {
      g.classList.remove("node-selected", "node-highlight-in", "node-highlight-out", "node-dim");
    });
    edgeEls.forEach(({ isPrereq, el }) => {
      el.classList.remove("edge-dim", "edge-highlight-in", "edge-highlight-out");
      el.setAttribute("marker-end", isPrereq ? "url(#arrow-prereq)" : "url(#arrow-sec)");
    });
  }

  function selectNode(id) {
    const n = nodesById.get(id);
    if (!n) return;
    selectedId = id;

    const directIn = new Set();
    const directOut = new Set();
    edgeEls.forEach(({ edge, isPrereq, el }) => {
      if (!isPrereq && !toggleSecondary.checked) return;
      el.classList.remove("edge-dim", "edge-highlight-in", "edge-highlight-out");
      if (edge.to === id) {
        directIn.add(edge.from);
        el.classList.add("edge-highlight-in");
        el.setAttribute("marker-end", "url(#arrow-in)");
      } else if (edge.from === id) {
        directOut.add(edge.to);
        el.classList.add("edge-highlight-out");
        el.setAttribute("marker-end", "url(#arrow-out)");
      } else {
        el.classList.add("edge-dim");
        el.setAttribute("marker-end", isPrereq ? "url(#arrow-prereq)" : "url(#arrow-sec)");
      }
    });

    nodeGroupEls.forEach((g, nid) => {
      g.classList.remove("node-selected", "node-highlight-in", "node-highlight-out", "node-dim");
      if (nid === id) g.classList.add("node-selected");
      else if (directIn.has(nid)) g.classList.add("node-highlight-in");
      else if (directOut.has(nid)) g.classList.add("node-highlight-out");
      else g.classList.add("node-dim");
    });

    // Populate drawer using textContent ONLY
    document.getElementById("d-title").textContent = n.name;
    document.getElementById("d-id").textContent = n.id + (n.canonicalKey ? " · canonicalKey: " + n.canonicalKey : "");

    const badges = document.getElementById("d-badges");
    badges.textContent = "";
    const meta = STATUS_META[n.status] || STATUS_META.available;
    const medal = MEDAL_META[n.medal] || MEDAL_META.none;
    [
      meta.icon + " " + meta.label,
      medal.icon + " " + medal.label,
      "阶段 " + n.stage,
      "Bloom: " + n.bloomLevel,
      "难度 " + n.difficulty + "/5"
    ].forEach((txt) => {
      const b = document.createElement("span");
      b.className = "badge";
      b.textContent = txt;
      badges.appendChild(b);
    });

    document.getElementById("d-hook").textContent = n.hook;
    document.getElementById("d-plain").textContent = n.plainSummary;
    document.getElementById("d-def").textContent = n.definition;

    const symSec = document.getElementById("d-sym-sec");
    const symBody = document.getElementById("d-sym-body");
    symBody.textContent = "";
    if (n.symbolTable && n.symbolTable.length > 0) {
      symSec.classList.remove("hidden");
      n.symbolTable.forEach((s) => {
        const tr = document.createElement("tr");
        const td1 = document.createElement("td");
        td1.textContent = s.symbol;
        const td2 = document.createElement("td");
        td2.textContent = s.meaning;
        tr.appendChild(td1);
        tr.appendChild(td2);
        symBody.appendChild(tr);
      });
    } else {
      symSec.classList.add("hidden");
    }

    const sm2Grid = document.getElementById("d-sm2-grid");
    sm2Grid.textContent = "";
    const pr = n.progress;
    const kvList = [
      ["简易度 EF", pr ? pr.easeFactor.toFixed(2) : "2.50（初始）"],
      ["连续答对 n", pr ? String(pr.repetitions) : "0"],
      ["间隔天数", pr ? pr.intervalDays + " 天" : "0 天"],
      ["下次复习", pr && pr.nextReviewAt ? pr.nextReviewAt : "未安排"],
      ["最近作答", pr && pr.lastReviewedAt ? pr.lastReviewedAt : "未作答"],
      ["累计尝试", pr ? String(pr.totalAttempts) : "0"]
    ];
    kvList.forEach(([k, v]) => {
      const div = document.createElement("div");
      div.className = "kv-item";
      const ks = document.createElement("span");
      ks.className = "k";
      ks.textContent = k + ":";
      const vs = document.createElement("span");
      vs.textContent = v;
      div.appendChild(ks);
      div.appendChild(vs);
      sm2Grid.appendChild(div);
    });

    const pSec = document.getElementById("d-pending-sec");
    const pList = document.getElementById("d-pending-list");
    pList.textContent = "";
    if (n.pendingQuestions && n.pendingQuestions.length > 0) {
      pSec.classList.remove("hidden");
      n.pendingQuestions.forEach((pq) => {
        const p = document.createElement("p");
        p.style.marginBottom = "4px";
        p.textContent = "• [" + pq.source + "] " + pq.questionId + "：" + pq.promptSummary;
        pList.appendChild(p);
      });
    } else {
      pSec.classList.add("hidden");
    }

    const relEl = document.getElementById("d-relations");
    relEl.textContent = "";
    function renderRelGroup(label, ids) {
      const wrap = document.createElement("div");
      wrap.style.marginBottom = "6px";
      const lb = document.createElement("div");
      lb.style.fontSize = "11.5px";
      lb.style.color = "#94a3b8";
      lb.textContent = label + "：";
      wrap.appendChild(lb);
      if (ids.length === 0) {
        const none = document.createElement("span");
        none.style.fontSize = "11.5px";
        none.textContent = "无";
        wrap.appendChild(none);
      } else {
        ids.forEach((rid) => {
          const rn = nodesById.get(rid);
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "link-chip";
          chip.textContent = rn ? rn.name : rid;
          chip.addEventListener("click", () => selectNode(rid));
          wrap.appendChild(chip);
        });
      }
      relEl.appendChild(wrap);
    }
    renderRelGroup("直接前置（蓝）", incomingPrereq.get(id) || []);
    renderRelGroup("直接后续（绿）", outgoingPrereq.get(id) || []);

    copyFeedback.textContent = "";
    copyFallback.classList.add("hidden");
    copyFallback.value = buildNodePrompt(n);
    drawer.classList.remove("hidden");
  }

  document.getElementById("d-close").addEventListener("click", clearSelection);

  document.getElementById("d-copy-btn").addEventListener("click", async () => {
    if (!selectedId) return;
    const n = nodesById.get(selectedId);
    const text = buildNodePrompt(n);
    copyFallback.value = text;

    // Strategy 1: modern Clipboard API
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        copyFeedback.textContent = "已复制提示词到剪贴板！";
        copyFallback.classList.add("hidden");
        return;
      } catch {
        // fallback below (e.g. file:// origin restriction)
      }
    }

    // Strategy 2: hidden textarea + execCommand('copy')
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      if (ok) {
        copyFeedback.textContent = "已通过兼容模式复制提示词！";
        copyFallback.classList.add("hidden");
        return;
      }
    } catch {
      // fallback to visible selectable textarea
    }

    // Strategy 3: visible selected textarea
    copyFallback.classList.remove("hidden");
    copyFallback.focus();
    copyFallback.select();
    copyFeedback.textContent = "当前环境禁止自动复制，已为你选中文本，请按 Ctrl+C / Cmd+C 复制。";
  });

  window.addEventListener("resize", resetView);
  resetView();
})();
</script>
</body>
</html>
`;
}

function escapeHtmlText(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ============================================================================
// Core Tool Implementations
// ============================================================================

export function handleCourseUpsertGraph(dataDir, args, now = new Date()) {
  if (!isPlainObject(args) || !isPlainObject(args.graph)) {
    throw new Error("参数错误：必须提供对象类型的 graph 字段。");
  }
  const autoExportView = args.autoExportView !== false;
  const normalizeStages = args.normalizeStages === true;

  const check = validateCourseGraph(args.graph, { normalizeStages });
  if (!check.valid) {
    return {
      ok: false,
      error: "课程图谱语义校验失败，已拒绝写入并保留原有效文件。",
      errors: check.errors,
      warnings: check.warnings,
      stageConflicts: check.stageConflicts,
    };
  }

  const today = getLocalToday(now);
  const paths = getPaths(dataDir);
  const coursePath = resolveSafeFile(paths.coursesDir, `${check.graph.courseId}.json`);
  const existed = fs.existsSync(coursePath);

  let existingCreatedAt = null;
  let backupPath = null;
  if (existed) {
    try {
      const oldParsed = JSON.parse(fs.readFileSync(coursePath, "utf8"));
      if (oldParsed && isValidDateString(oldParsed.createdAt)) {
        existingCreatedAt = oldParsed.createdAt;
      }
    } catch {
      // backup old corrupt file before overwrite
    }
    backupPath = backupFile(coursePath, paths.backupsDir, now);
  }

  const toSave = {
    ...check.graph,
    createdAt: check.graph.createdAt || existingCreatedAt || today,
    updatedAt: today,
  };
  atomicWriteJson(coursePath, toSave);

  const result = {
    ok: true,
    courseId: toSave.courseId,
    coursePath,
    replacedExisting: existed,
    backupPath,
    nodeCount: toSave.nodes.length,
    edgeCount: toSave.edges.length,
    stageChanges: check.stageChanges,
    warnings: check.warnings,
    view: null,
  };

  if (autoExportView) {
    result.view = handleGraphExportView(dataDir, { courseId: toSave.courseId }, now);
    if (Array.isArray(result.view.warnings) && result.view.warnings.length > 0) {
      result.warnings.push(...result.view.warnings);
    }
  }

  return result;
}

export function handleCourseGetOverview(dataDir, args = {}, now = new Date()) {
  const warnings = [];
  const today = getLocalToday(now);
  const paths = getPaths(dataDir);
  const progress = loadProgress(dataDir, warnings, now);
  const pending = loadPending(dataDir, warnings, now);

  if (args && args.courseId !== undefined && args.courseId !== null && args.courseId !== "") {
    const graph = loadCourseGraph(dataDir, args.courseId);
    const overview = summarizeCourse(graph, progress, pending, today);
    return {
      ok: true,
      mode: "single",
      asOfDate: today,
      ...overview,
      warnings,
    };
  }

  const courses = [];
  const courseErrors = [];
  if (fs.existsSync(paths.coursesDir)) {
    const files = fs
      .readdirSync(paths.coursesDir)
      .filter((f) => f.endsWith(".json") && !f.startsWith(".tmp."))
      .sort();
    for (const f of files) {
      const cid = f.slice(0, -5);
      try {
        const graph = loadCourseGraph(dataDir, cid);
        courses.push(summarizeCourse(graph, progress, pending, today));
      } catch (err) {
        courseErrors.push({ courseId: cid, error: err.message });
      }
    }
  }

  return {
    ok: true,
    mode: "all",
    asOfDate: today,
    totalCourses: courses.length,
    courses,
    courseErrors,
    warnings,
  };
}

export function handleStudyRecommendNext(dataDir, args = {}, now = new Date()) {
  const warnings = [];
  const today = getLocalToday(now);
  const graph = loadCourseGraph(dataDir, args.courseId);
  const progress = loadProgress(dataDir, warnings, now);
  const { prereqsByNode } = buildPrereqIndex(graph);

  const states = graph.nodes.map((n) => evaluateNodeState(n, progress.items, prereqsByNode, today));

  // Review pool: due OR weak (attempted)
  const reviewPool = states
    .filter((s) => s.due || s.isWeak)
    .sort((a, b) => {
      if (a.due !== b.due) return a.due ? -1 : 1;
      if (a.isBacklog !== b.isBacklog) return a.isBacklog ? -1 : 1;
      if (a.overdueDays !== b.overdueDays) return b.overdueDays - a.overdueDays;
      const efA = a.record ? a.record.easeFactor : 2.5;
      const efB = b.record ? b.record.easeFactor : 2.5;
      if (efA !== efB) return efA - efB;
      const nrA = a.record && a.record.nextReviewAt ? a.record.nextReviewAt : "9999-12-31";
      const nrB = b.record && b.record.nextReviewAt ? b.record.nextReviewAt : "9999-12-31";
      if (nrA !== nrB) return nrA.localeCompare(nrB);
      return a.node.id.localeCompare(b.node.id);
    });

  // New pool: unlocked and totalAttempts == 0
  const newPool = states
    .filter((s) => s.unlocked && !s.attempted)
    .sort((a, b) => {
      if (a.node.stage !== b.node.stage) return a.node.stage - b.node.stage;
      if (a.node.difficulty !== b.node.difficulty) return a.node.difficulty - b.node.difficulty;
      return a.node.id.localeCompare(b.node.id);
    });

  let reviewPick = null;
  let reviewFallbackReason = null;
  if (reviewPool.length > 0) {
    const s = reviewPool[0];
    reviewPick = {
      nodeId: s.node.id,
      name: s.node.name,
      stage: s.node.stage,
      status: s.status,
      reason: s.isBacklog
        ? `逾期积压 ${s.overdueDays} 天（阈值 ${s.backlogThreshold} 天）`
        : s.due
        ? `已到期（nextReviewAt=${s.record.nextReviewAt}）`
        : `薄弱项（EF=${s.record.easeFactor.toFixed(2)}, n=${s.record.repetitions}）`,
      easeFactor: s.record.easeFactor,
      repetitions: s.record.repetitions,
      nextReviewAt: s.record.nextReviewAt,
      medal: s.medal,
    };
  } else {
    const upcoming = states
      .filter((s) => s.attempted && s.record && s.record.nextReviewAt)
      .sort((a, b) => a.record.nextReviewAt.localeCompare(b.record.nextReviewAt));
    if (upcoming.length > 0) {
      reviewFallbackReason = `当前无到期或薄弱复习点；最近待复习节点为「${upcoming[0].node.name}」（${upcoming[0].node.id}，${upcoming[0].record.nextReviewAt}）。`;
    } else {
      reviewFallbackReason = "尚无已作答知识点，暂无复习池；建议先从可解锁新节点开始学习。";
    }
  }

  let newPick = null;
  let newFallbackReason = null;
  if (newPool.length > 0) {
    const s = newPool[0];
    newPick = {
      nodeId: s.node.id,
      name: s.node.name,
      stage: s.node.stage,
      bloomLevel: s.node.bloomLevel,
      difficulty: s.node.difficulty,
      hook: s.node.hook,
      reason: s.prereqs.length === 0 ? "无前置依赖，可直接开局学习" : "全部前置节点已获得奖牌，已解锁",
    };
  } else {
    const lockedUnattempted = states.filter((s) => !s.attempted && !s.unlocked);
    if (lockedUnattempted.length > 0) {
      newFallbackReason = `当前无已解锁未学新节点；尚有 ${lockedUnattempted.length} 个未学节点被前置依赖锁定，请先复习/攻克前置节点。`;
    } else {
      newFallbackReason = "全部节点均已有作答记录，当前无未学新节点；建议转为巩固复习或综合测验。";
    }
  }

  const promptParts = [];
  if (reviewPick) {
    promptParts.push(`复习「${reviewPick.name}」（${reviewPick.nodeId}）`);
  }
  if (newPick) {
    promptParts.push(`学习新节点「${newPick.name}」（${newPick.nodeId}）`);
  }
  const openingPrompt =
    promptParts.length > 0
      ? `今日「${graph.title}」推荐：先${promptParts.join("，再")}。请先用一句话 hook 和大白话讲透，再给最小示例与 1 道自检题。`
      : `「${graph.title}」当前无到期复习和未学新节点，请直接基于本课程做一次薄弱点排查或综合期末演练。`;

  const backlogCount = states.filter((s) => s.isBacklog).length;
  return {
    ok: true,
    courseId: graph.courseId,
    asOfDate: today,
    review: reviewPick,
    reviewFallbackReason,
    newNode: newPick,
    newFallbackReason,
    backlogCount,
    backlogReminder:
      backlogCount > 0 ? `只读提醒：当前有 ${backlogCount} 个逾期积压知识点（未提交作答前不会修改任何数据）。` : null,
    openingPrompt,
    warnings,
  };
}

export function handleExamComputeWeights(dataDir, args = {}, now = new Date()) {
  const warnings = [];
  const today = getLocalToday(now);
  const graph = loadCourseGraph(dataDir, args.courseId);
  const progress = loadProgress(dataDir, warnings, now);

  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  let targetNodes;
  if (args.nodeIds !== undefined && args.nodeIds !== null) {
    if (!Array.isArray(args.nodeIds)) {
      throw new Error("nodeIds 必须为数组");
    }
    const seen = new Set();
    targetNodes = [];
    for (const nid of args.nodeIds) {
      if (!nodeMap.has(nid)) {
        throw new Error(`nodeId "${nid}" 不存在于课程 "${graph.courseId}" 图谱中。`);
      }
      if (!seen.has(nid)) {
        seen.add(nid);
        targetNodes.push(nodeMap.get(nid));
      }
    }
  } else {
    targetNodes = [...graph.nodes];
  }

  let totalQuestions = null;
  if (args.totalQuestions !== undefined && args.totalQuestions !== null) {
    if (!Number.isInteger(args.totalQuestions) || args.totalQuestions < 1) {
      throw new Error("totalQuestions 必须为 >= 1 的整数");
    }
    totalQuestions = args.totalQuestions;
  }

  const mainPool = [];
  const probePool = [];

  for (const node of targetNodes) {
    const rec = hasOwn(progress.items, node.id) ? progress.items[node.id] : null;
    if (!rec || rec.totalAttempts === 0) {
      mainPool.push({
        nodeId: node.id,
        name: node.name,
        stage: node.stage,
        pool: "main",
        weight: 1.0,
        reasons: ["未作答基线 1.0"],
        easeFactor: rec ? rec.easeFactor : 2.5,
        repetitions: rec ? rec.repetitions : 0,
        nextReviewAt: rec ? rec.nextReviewAt : null,
        medal: rec ? rec.medal : "none",
      });
      continue;
    }

    const isMasteredNotDue = rec.repetitions >= 3 && rec.nextReviewAt && rec.nextReviewAt > today;
    if (isMasteredNotDue) {
      probePool.push({
        nodeId: node.id,
        name: node.name,
        stage: node.stage,
        pool: "probe",
        weight: 1.0,
        reasons: [`已掌握且未到期（n=${rec.repetitions}, nextReviewAt=${rec.nextReviewAt}）`],
        easeFactor: rec.easeFactor,
        repetitions: rec.repetitions,
        nextReviewAt: rec.nextReviewAt,
        medal: rec.medal,
      });
      continue;
    }

    let weight = 1.0;
    const reasons = ["基线 1.0"];
    const due = Boolean(rec.nextReviewAt && rec.nextReviewAt <= today);
    const lowMastery = rec.easeFactor < 2.0 || (rec.totalAttempts > 0 && rec.repetitions === 0);
    if (due) {
      weight *= 2.0;
      reasons.push(`到期复习 ×2.0（nextReviewAt=${rec.nextReviewAt}）`);
    }
    if (lowMastery) {
      weight *= 1.5;
      reasons.push(`低掌握度 ×1.5（EF=${rec.easeFactor.toFixed(2)}, n=${rec.repetitions}）`);
    }
    const capped = Math.min(3.0, round2(weight));
    if (weight > 3.0) {
      reasons.push("触发单节点上限 3.0");
    }
    mainPool.push({
      nodeId: node.id,
      name: node.name,
      stage: node.stage,
      pool: "main",
      weight: capped,
      reasons,
      easeFactor: rec.easeFactor,
      repetitions: rec.repetitions,
      nextReviewAt: rec.nextReviewAt,
      medal: rec.medal,
    });
  }

  mainPool.sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    if (a.easeFactor !== b.easeFactor) return a.easeFactor - b.easeFactor;
    return a.nodeId.localeCompare(b.nodeId);
  });

  probePool.sort((a, b) => {
    if (a.easeFactor !== b.easeFactor) return a.easeFactor - b.easeFactor;
    const na = a.nextReviewAt || "9999-12-31";
    const nb = b.nextReviewAt || "9999-12-31";
    if (na !== nb) return na.localeCompare(nb);
    return a.nodeId.localeCompare(b.nodeId);
  });

  const notes = [];
  let fallbackMode = "none";
  let mainTargetCount = totalQuestions;
  let probeTargetCount = 0;
  let effectivePoolOrder = [];

  if (totalQuestions !== null) {
    if (mainPool.length === 0 && probePool.length > 0) {
      // Reverse fallback: all nodes mastered & not due
      fallbackMode = "probe_as_main";
      mainTargetCount = 0;
      probeTargetCount = totalQuestions;
      notes.push("主池为空（全部目标节点均已掌握且未到期），已反向回退至抽检池按 EF 升序、nextReviewAt 升序补足题量。");
      effectivePoolOrder = probePool.slice(0, totalQuestions);
    } else if (probePool.length === 0) {
      fallbackMode = "no_probe_pool";
      mainTargetCount = totalQuestions;
      probeTargetCount = 0;
      notes.push("抽检池为空，已自动回退为 100% 从主池分配题量。");
      effectivePoolOrder = mainPool;
    } else if (totalQuestions < 5) {
      fallbackMode = "total_below_5";
      mainTargetCount = totalQuestions;
      probeTargetCount = 0;
      notes.push(`totalQuestions=${totalQuestions} < 5，不单独划拨抽检配额，已自动回退到主池分配。`);
      effectivePoolOrder = mainPool;
    } else {
      const minProbe = Math.ceil(totalQuestions * 0.1);
      const maxProbe = Math.max(minProbe, Math.floor(totalQuestions * 0.2));
      const ideal = Math.round(totalQuestions * 0.15);
      const clamped = Math.max(minProbe, Math.min(maxProbe, ideal));
      probeTargetCount = Math.min(probePool.length, clamped);
      mainTargetCount = totalQuestions - probeTargetCount;
      notes.push(`抽检池目标占比 10%–20%：本次划拨抽检 ${probeTargetCount} 题、主池 ${mainTargetCount} 题。`);
      effectivePoolOrder = [...mainPool, ...probePool.slice(0, probeTargetCount)];
    }
  } else {
    if (mainPool.length === 0 && probePool.length > 0) {
      fallbackMode = "probe_as_main";
      notes.push("主池为空（全部目标节点均已掌握且未到期），请从抽检池按 EF 升序、nextReviewAt 升序抽题。");
      effectivePoolOrder = probePool;
    } else if (probePool.length === 0) {
      fallbackMode = "no_probe_pool";
      notes.push("抽检池为空，全部题量均由主池承担。");
      effectivePoolOrder = mainPool;
    } else {
      notes.push("未指定 totalQuestions：若总题量 >= 5，请从抽检池抽取 10%–20% 题量，其余来自主池。");
      effectivePoolOrder = [...mainPool, ...probePool];
    }
  }

  return {
    ok: true,
    courseId: graph.courseId,
    asOfDate: today,
    totalQuestions,
    fallbackMode,
    mainTargetCount,
    probeTargetCount,
    mainPool,
    probePool,
    recommendedOrder: effectivePoolOrder.map((x) => x.nodeId),
    notes,
    warnings,
  };
}

export function handleQuizSavePending(dataDir, args = {}, now = new Date()) {
  if (!isPlainObject(args) || !Array.isArray(args.items)) {
    throw new Error("参数错误：items 必须为数组。");
  }
  const warnings = [];
  const today = getLocalToday(now);
  const paths = getPaths(dataDir);
  const pending = loadPending(dataDir, warnings, now);
  const byId = new Map(pending.items.map((item) => [item.questionId, item]));

  let createdCount = 0;
  let updatedCount = 0;

  for (const [idx, patch] of args.items.entries()) {
    if (!isPlainObject(patch)) {
      throw new Error(`items[${idx}] 必须为对象`);
    }
    if (typeof patch.questionId !== "string" || !patch.questionId.trim()) {
      throw new Error(`items[${idx}].questionId 必填`);
    }
    const qid = patch.questionId.trim();
    const existing = byId.get(qid);

    if (existing) {
      const merged = { ...existing };
      if (patch.courseId !== undefined) {
        assertValidCourseId(patch.courseId);
        merged.courseId = patch.courseId;
      }
      if (patch.nodeIds !== undefined) {
        if (!Array.isArray(patch.nodeIds) || patch.nodeIds.length === 0 || patch.nodeIds.some((n) => typeof n !== "string" || !n.trim())) {
          throw new Error(`items[${idx}].nodeIds 必须为非空字符串数组`);
        }
        merged.nodeIds = patch.nodeIds;
      }
      if (patch.promptSummary !== undefined) {
        if (typeof patch.promptSummary !== "string" || !patch.promptSummary.trim()) {
          throw new Error(`items[${idx}].promptSummary 必须为非空字符串`);
        }
        merged.promptSummary = patch.promptSummary;
      }
      if (hasOwn(patch, "questionText")) {
        if (patch.questionText !== null && typeof patch.questionText !== "string") {
          throw new Error(`items[${idx}].questionText 必须为字符串或 null`);
        }
        merged.questionText = patch.questionText;
      }
      if (hasOwn(patch, "options")) {
        if (patch.options !== null && (!Array.isArray(patch.options) || patch.options.some((o) => typeof o !== "string"))) {
          throw new Error(`items[${idx}].options 必须为字符串数组或 null`);
        }
        merged.options = patch.options;
      }
      if (hasOwn(patch, "rubric")) {
        if (patch.rubric !== null && typeof patch.rubric !== "string") {
          throw new Error(`items[${idx}].rubric 必须为字符串或 null`);
        }
        merged.rubric = patch.rubric;
      }
      if (patch.source !== undefined) {
        if (!PENDING_SOURCES.has(patch.source)) {
          throw new Error(`items[${idx}].source 非法: ${JSON.stringify(patch.source)}`);
        }
        merged.source = patch.source;
      }
      if (patch.status !== undefined) {
        if (!PENDING_STATUSES.has(patch.status)) {
          throw new Error(`items[${idx}].status 非法: ${JSON.stringify(patch.status)}`);
        }
        merged.status = patch.status;
      }
      if (patch.createdAt !== undefined) {
        if (!isValidDateString(patch.createdAt)) {
          throw new Error(`items[${idx}].createdAt 非法: ${JSON.stringify(patch.createdAt)}`);
        }
        merged.createdAt = patch.createdAt;
      }
      byId.set(qid, merged);
      updatedCount += 1;
    } else {
      assertValidCourseId(patch.courseId);
      if (!Array.isArray(patch.nodeIds) || patch.nodeIds.length === 0 || patch.nodeIds.some((n) => typeof n !== "string" || !n.trim())) {
        throw new Error(`items[${idx}].nodeIds 必须为非空字符串数组（新增题目必填）`);
      }
      if (typeof patch.promptSummary !== "string" || !patch.promptSummary.trim()) {
        throw new Error(`items[${idx}].promptSummary 必填（新增题目）`);
      }
      if (!PENDING_SOURCES.has(patch.source)) {
        throw new Error(`items[${idx}].source 非法（允许：stage_exam / final_exam / self_check）`);
      }
      const status = patch.status ?? "open";
      if (!PENDING_STATUSES.has(status)) {
        throw new Error(`items[${idx}].status 非法（允许：open / answered / dismissed）`);
      }
      const createdAt = patch.createdAt ?? today;
      if (!isValidDateString(createdAt)) {
        throw new Error(`items[${idx}].createdAt 非法`);
      }
      const newEntry = {
        questionId: qid,
        courseId: patch.courseId,
        nodeIds: patch.nodeIds,
        promptSummary: patch.promptSummary,
        source: patch.source,
        createdAt,
        status,
      };
      if (hasOwn(patch, "questionText") && patch.questionText !== undefined) {
        if (patch.questionText !== null && typeof patch.questionText !== "string") {
          throw new Error(`items[${idx}].questionText 必须为字符串或 null`);
        }
        newEntry.questionText = patch.questionText;
      }
      if (hasOwn(patch, "options") && patch.options !== undefined) {
        if (patch.options !== null && (!Array.isArray(patch.options) || patch.options.some((o) => typeof o !== "string"))) {
          throw new Error(`items[${idx}].options 必须为字符串数组或 null`);
        }
        newEntry.options = patch.options;
      }
      if (hasOwn(patch, "rubric") && patch.rubric !== undefined) {
        if (patch.rubric !== null && typeof patch.rubric !== "string") {
          throw new Error(`items[${idx}].rubric 必须为字符串或 null`);
        }
        newEntry.rubric = patch.rubric;
      }
      byId.set(qid, newEntry);
      createdCount += 1;
    }
  }

  const nextPending = {
    schemaVersion: 1,
    updatedAt: today,
    items: Array.from(byId.values()),
  };
  atomicWriteJson(paths.pending, nextPending);

  return {
    ok: true,
    createdCount,
    updatedCount,
    totalCount: nextPending.items.length,
    openCount: nextPending.items.filter((i) => i.status === "open").length,
    warnings,
  };
}

export function handleQuizListPending(dataDir, args = {}, now = new Date()) {
  const warnings = [];
  const pending = loadPending(dataDir, warnings, now);
  const status = args.status ?? "open";
  let courseId = null;
  if (args.courseId !== undefined && args.courseId !== null && args.courseId !== "") {
    courseId = assertValidCourseId(args.courseId);
  }
  if (status !== "all" && !PENDING_STATUSES.has(status)) {
    throw new Error(`非法 status "${status}"（允许：open / answered / dismissed / all）`);
  }

  const items = pending.items.filter((item) => {
    if (courseId && item.courseId !== courseId) return false;
    if (status !== "all" && item.status !== status) return false;
    return true;
  });

  return {
    ok: true,
    courseId,
    status,
    count: items.length,
    items,
    warnings,
  };
}

export function handleMasterySubmitResults(dataDir, args = {}, now = new Date(), hooks = {}) {
  const warnings = [];
  const today = getLocalToday(now);
  const paths = getPaths(dataDir);

  if (!isPlainObject(args)) throw new Error("参数错误：必须提供对象。");
  const graph = loadCourseGraph(dataDir, args.courseId);
  const validNodeIds = new Set(graph.nodes.map((n) => n.id));

  if (typeof args.submissionId !== "string" || !args.submissionId.trim()) {
    throw new Error("submissionId 必须为非空字符串。");
  }
  const submissionId = args.submissionId.trim();

  if (!Array.isArray(args.results)) {
    throw new Error("results 必须为数组。");
  }

  const resolvedQuestionIds = Array.isArray(args.resolvedQuestionIds)
    ? args.resolvedQuestionIds.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim())
    : [];

  // Validate all nodeIds and q values BEFORE mutating anything
  const grouped = new Map();
  const skippedNodeIds = [];
  for (const [idx, entry] of args.results.entries()) {
    if (!isPlainObject(entry)) throw new Error(`results[${idx}] 必须为对象。`);
    if (typeof entry.nodeId !== "string" || !validNodeIds.has(entry.nodeId)) {
      throw new Error(`results[${idx}].nodeId "${String(entry.nodeId)}" 不存在于课程 "${graph.courseId}" 图谱中，已拒收以防脏数据污染。`);
    }
    if (!Number.isInteger(entry.q) || entry.q < 0 || entry.q > 5) {
      throw new Error(`results[${idx}].q 必须为 0–5 的整数（0 表示未作答跳过）。`);
    }
    if (entry.q === 0) {
      skippedNodeIds.push(entry.nodeId);
      continue;
    }
    const list = grouped.get(entry.nodeId) || [];
    list.push(entry.q);
    grouped.set(entry.nodeId, list);
  }

  const progress = loadProgress(dataDir, warnings, now);

  // Idempotency guard
  if (progress.recentSubmissionIds.includes(submissionId)) {
    return {
      ok: false,
      duplicate: true,
      submissionId,
      courseId: graph.courseId,
      reviewedOn: today,
      message: `重复提交已拦截：submissionId "${submissionId}" 已存在于 recentSubmissionIds 中，未重复计算 SM-2。`,
      warnings,
    };
  }

  const updates = [];
  const nextItems = { ...progress.items };

  for (const [nodeId, qs] of grouped.entries()) {
    const minQ = Math.min(...qs);
    const tookLowest = qs.length > 1;
    const prev = hasOwn(nextItems, nodeId) ? nextItems[nodeId] : null;
    const { nextItem, delta } = computeSm2Update(prev, minQ, today);
    nextItems[nodeId] = nextItem;
    updates.push({
      nodeId,
      rawQualities: qs,
      q: minQ,
      tookLowest,
      ...delta,
    });
  }

  const nextRecent = [...progress.recentSubmissionIds, submissionId].slice(-MAX_RECENT_SUBMISSIONS);
  const nextProgress = {
    schemaVersion: 1,
    updatedAt: today,
    recentSubmissionIds: nextRecent,
    items: nextItems,
  };

  // Step 1: atomically persist progress.json
  atomicWriteJson(paths.progress, nextProgress);

  // Step 2: update pending.json for resolvedQuestionIds (with partial-failure tolerance)
  let pendingUpdatedCount = 0;
  let partialSuccess = false;
  let unresolvedQuestionIds = [];
  if (resolvedQuestionIds.length > 0) {
    try {
      const pending = loadPending(dataDir, warnings, now);
      const idSet = new Set(resolvedQuestionIds);
      const nextPendingItems = pending.items.map((item) => {
        if (idSet.has(item.questionId) && item.status !== "answered") {
          pendingUpdatedCount += 1;
          return { ...item, status: "answered" };
        }
        return item;
      });
      const nextPending = {
        schemaVersion: 1,
        updatedAt: today,
        items: nextPendingItems,
      };
      if (typeof hooks.writePending === "function") {
        hooks.writePending(paths.pending, nextPending);
      } else {
        atomicWriteJson(paths.pending, nextPending);
      }
    } catch (err) {
      partialSuccess = true;
      unresolvedQuestionIds = [...resolvedQuestionIds];
      const msg =
        `部分成功告警：progress.json 已成功提交（submissionId=${submissionId}），但更新 pending.json 失败（${err.message}）。` +
        `请立即使用 quiz_save_pending 将以下 questionId 幂等补标为 answered：${unresolvedQuestionIds.join(", ")}`;
      logError(msg);
      warnings.push(msg);
    }
  }

  return {
    ok: true,
    partialSuccess,
    submissionId,
    courseId: graph.courseId,
    reviewedOn: today,
    updatedCount: updates.length,
    skippedNodeIds,
    updates,
    pendingUpdatedCount,
    unresolvedQuestionIds,
    warnings,
  };
}

export function handleGraphExportView(dataDir, args = {}, now = new Date()) {
  const warnings = [];
  const today = getLocalToday(now);
  const paths = getPaths(dataDir);
  const graph = loadCourseGraph(dataDir, args.courseId);
  const progress = loadProgress(dataDir, warnings, now);
  const pending = loadPending(dataDir, warnings, now);
  const summary = summarizeCourse(graph, progress, pending, today);
  const { prereqsByNode } = buildPrereqIndex(graph);

  const openPending = pending.items.filter((p) => p.courseId === graph.courseId && p.status === "open");

  const nodesPayload = graph.nodes.map((n) => {
    const st = evaluateNodeState(n, progress.items, prereqsByNode, today);
    const pqs = openPending
      .filter((p) => p.nodeIds.includes(n.id))
      .map((p) => ({ questionId: p.questionId, source: p.source, promptSummary: p.promptSummary }));
    return {
      ...n,
      status: st.status,
      medal: st.medal,
      progress: st.record,
      pendingCount: pqs.length,
      pendingQuestions: pqs,
    };
  });

  const payload = {
    course: {
      courseId: graph.courseId,
      title: graph.title,
      createdAt: graph.createdAt,
      updatedAt: graph.updatedAt,
      objectives: graph.objectives,
    },
    summary: {
      asOfDate: summary.asOfDate,
      totalNodes: summary.totalNodes,
      attemptedNodes: summary.attemptedNodes,
      availableNewNodes: summary.availableNewNodes,
      dueCount: summary.dueCount,
      backlogCount: summary.backlogCount,
      weakCount: summary.weakCount,
      openPendingCount: summary.openPendingCount,
      medalDistribution: summary.medalDistribution,
      statusDistribution: summary.statusDistribution,
    },
    nodes: nodesPayload,
    edges: graph.edges,
  };

  const html = buildTalentTreeHtml(payload);
  const viewPath = resolveSafeFile(paths.viewsDir, `${graph.courseId}.html`);
  atomicWriteText(viewPath, html);

  return {
    ok: true,
    courseId: graph.courseId,
    viewPath,
    nodeCount: summary.totalNodes,
    statusDistribution: summary.statusDistribution,
    medalDistribution: summary.medalDistribution,
    openPendingCount: summary.openPendingCount,
    warnings,
  };
}

// ============================================================================
// MCP Tool Registry & JSON-RPC 2.0 Stdio Server
// ============================================================================

export const TOOL_DEFINITIONS = [
  {
    name: "course_upsert_graph",
    description:
      "校验并持久化课程知识图谱（强制 courseId 正则、命名空间、Bloom/难度、禁用关系词、DAG 无环、from.stage <= to.stage）。成功后备份旧图谱并原子写入，可选自动导出 HTML 天赋树。",
    inputSchema: {
      type: "object",
      properties: {
        graph: { type: "object", description: "完整课程图谱对象（含 courseId, title, objectives, nodes, edges）" },
        autoExportView: { type: "boolean", description: "是否自动导出 HTML 天赋树（默认 true）" },
        normalizeStages: { type: "boolean", description: "若存在 stage 倒挂，是否按拓扑顺序自动重排 stage（默认 false）" },
      },
      required: ["graph"],
    },
  },
  {
    name: "course_get_overview",
    description: "只读获取课程进度概览（省略 courseId 时汇总所有课程），含已解锁数、到期复习、只读积压提醒、奖牌分布与 open 待答题数。",
    inputSchema: {
      type: "object",
      properties: {
        courseId: { type: "string", description: "可选课程 ID；省略时汇总全部课程" },
      },
    },
  },
  {
    name: "study_recommend_next",
    description: "只读推荐今日学习任务：1 个到期/薄弱复习点 + 1 个已解锁未学新节点（含回退原因与开场提示词）。",
    inputSchema: {
      type: "object",
      properties: {
        courseId: { type: "string", description: "课程 ID" },
      },
      required: ["courseId"],
    },
  },
  {
    name: "exam_compute_weights",
    description: "只读计算分阶段考题/期末考的确定性节点权重（基线1.0、到期×2.0、低掌握×1.5、上限3.0）及 10%–20% 抽检池与双向回退。",
    inputSchema: {
      type: "object",
      properties: {
        courseId: { type: "string", description: "课程 ID" },
        nodeIds: { type: "array", items: { type: "string" }, description: "可选节点 ID 子集" },
        totalQuestions: { type: "integer", minimum: 1, description: "可选总题量，用于计算抽检池配额" },
      },
      required: ["courseId"],
    },
  },
  {
    name: "quiz_save_pending",
    description: "原子保存或更新 pending.json 中的待答题（支持新增 open、标记 dismissed，及按 questionId 幂等补标 answered）。",
    inputSchema: {
      type: "object",
      properties: {
        items: { type: "array", items: { type: "object" }, description: "待保存或更新的题目数组" },
      },
      required: ["items"],
    },
  },
  {
    name: "quiz_list_pending",
    description: "只读查询待答题清单（含可选完整题干、选项与评分要点），支持跨会话原题恢复。",
    inputSchema: {
      type: "object",
      properties: {
        courseId: { type: "string", description: "可选课程 ID 过滤" },
        status: { type: "string", enum: ["open", "answered", "dismissed", "all"], description: "状态过滤（默认 open）" },
      },
    },
  },
  {
    name: "mastery_submit_results",
    description: "提交明确作答结果，执行节点存在性校验、submissionId 幂等防重、同节点最低 q 合并、SM-2 精确计算与只升不降奖牌更新，先写 progress.json 再更新 pending.json。",
    inputSchema: {
      type: "object",
      properties: {
        courseId: { type: "string", description: "课程 ID" },
        submissionId: { type: "string", description: "本批次幂等提交 ID" },
        results: {
          type: "array",
          items: {
            type: "object",
            properties: {
              nodeId: { type: "string" },
              q: { type: "integer", minimum: 0, maximum: 5 },
            },
            required: ["nodeId", "q"],
          },
          description: "作答评分列表（q=0 跳过不更新）",
        },
        resolvedQuestionIds: {
          type: "array",
          items: { type: "string" },
          description: "可选：本批需要同步标记为 answered 的 questionId 列表",
        },
      },
      required: ["courseId", "submissionId", "results"],
    },
  },
  {
    name: "graph_export_view",
    description: "生成或刷新单文件纯离线交互 HTML 天赋树至 views/<courseId>.html。",
    inputSchema: {
      type: "object",
      properties: {
        courseId: { type: "string", description: "课程 ID" },
      },
      required: ["courseId"],
    },
  },
];

export function callTool(name, args, dataDir = resolveDataDir(), now = new Date()) {
  switch (name) {
    case "course_upsert_graph":
      return handleCourseUpsertGraph(dataDir, args, now);
    case "course_get_overview":
      return handleCourseGetOverview(dataDir, args, now);
    case "study_recommend_next":
      return handleStudyRecommendNext(dataDir, args, now);
    case "exam_compute_weights":
      return handleExamComputeWeights(dataDir, args, now);
    case "quiz_save_pending":
      return handleQuizSavePending(dataDir, args, now);
    case "quiz_list_pending":
      return handleQuizListPending(dataDir, args, now);
    case "mastery_submit_results":
      return handleMasterySubmitResults(dataDir, args, now);
    case "graph_export_view":
      return handleGraphExportView(dataDir, args, now);
    default:
      throw new Error(`未知工具: ${name}`);
  }
}

function sendJsonRpc(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function handleJsonRpcMessage(msg) {
  if (!isPlainObject(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    if (msg && hasOwn(msg, "id")) {
      sendJsonRpc({
        jsonrpc: "2.0",
        id: msg.id ?? null,
        error: { code: -32600, message: "Invalid Request" },
      });
    }
    return;
  }

  const hasId = hasOwn(msg, "id");
  const id = msg.id;

  // Notifications have no id
  if (!hasId) {
    return;
  }

  try {
    if (msg.method === "initialize") {
      const clientVersion = msg.params && typeof msg.params.protocolVersion === "string"
        ? msg.params.protocolVersion
        : DEFAULT_PROTOCOL_VERSION;
      sendJsonRpc({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: clientVersion,
          capabilities: { tools: {} },
          serverInfo: {
            name: SERVER_NAME,
            version: SERVER_VERSION,
          },
        },
      });
      return;
    }

    if (msg.method === "ping") {
      sendJsonRpc({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (msg.method === "tools/list") {
      sendJsonRpc({
        jsonrpc: "2.0",
        id,
        result: { tools: TOOL_DEFINITIONS },
      });
      return;
    }

    if (msg.method === "tools/call") {
      const params = isPlainObject(msg.params) ? msg.params : {};
      const toolName = params.name;
      const toolArgs = isPlainObject(params.arguments) ? params.arguments : {};
      if (typeof toolName !== "string" || !toolName) {
        sendJsonRpc({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Missing tool name" },
        });
        return;
      }
      try {
        const result = callTool(toolName, toolArgs, resolveDataDir(), new Date());
        const isError = result && result.ok === false;
        sendJsonRpc({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            isError: Boolean(isError),
          },
        });
      } catch (toolErr) {
        logError(`Tool error (${toolName}): ${toolErr.message}`);
        sendJsonRpc({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ ok: false, error: toolErr.message }, null, 2) }],
            isError: true,
          },
        });
      }
      return;
    }

    sendJsonRpc({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${msg.method}` },
    });
  } catch (err) {
    logError(`Internal error: ${err.stack || err.message}`);
    sendJsonRpc({
      jsonrpc: "2.0",
      id,
      error: { code: -32603, message: err.message },
    });
  }
}

function startStdioServer() {
  process.stdin.setEncoding("utf8");
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      logError(`JSON parse error: ${err.message}`);
      sendJsonRpc({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      return;
    }
    handleJsonRpcMessage(parsed);
  });

  rl.on("close", () => {
    process.exit(0);
  });
}

const isMainModule = (() => {
  if (!process.argv[1]) return false;
  try {
    return path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
  } catch {
    return false;
  }
})();

if (isMainModule) {
  startStdioServer();
}
