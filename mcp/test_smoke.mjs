#!/usr/bin/env node
/**
 * Zero-dependency unit tests + real stdio subprocess E2E smoke test
 * for Study Architect v0.1 MCP Server.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import {
  addLocalDays,
  assertValidCourseId,
  computeSm2Update,
  diffLocalDays,
  escapeJsonForHtml,
  getLocalToday,
  handleCourseGetOverview,
  handleCourseUpsertGraph,
  handleExamComputeWeights,
  handleGraphExportView,
  handleMasterySubmitResults,
  handleQuizListPending,
  handleQuizSavePending,
  handleStudyRecommendNext,
  isValidDateString,
  validateCourseGraph,
} from "./server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(__dirname, "server.mjs");

function makeTempDir(prefix = "study-arch-smoke-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function makeSampleGraph(courseId = "py-data", overrides = {}) {
  return {
    schemaVersion: 1,
    courseId,
    title: "Python 数据分析测试课",
    objectives: [
      {
        id: "obj-01",
        text: "运用 pandas 完成表格清洗与索引过滤",
        bloomLevel: "应用",
        criteria: "独立写出过滤与缺失值处理代码并给出正确结果",
      },
    ],
    nodes: [
      {
        id: `${courseId}:n01`,
        canonicalKey: "python.pandas.dataframe",
        name: "DataFrame 基础",
        definition: "二维带标签表格数据结构。",
        hook: "为什么 DataFrame 比嵌套列表更适合数据分析？",
        plainSummary: "会写代码的超级 Excel 表。",
        symbolTable: [{ symbol: "df.shape", meaning: "表格行列维度" }],
        bloomLevel: "理解",
        difficulty: 1,
        stage: 1,
      },
      {
        id: `${courseId}:n02`,
        canonicalKey: null,
        name: "索引与切片 <script>alert(1)</script>",
        definition: "使用 loc/iloc 与布尔条件选取数据子集。\u2028跨行\u2029分隔",
        hook: "loc[1:3] 和 iloc[1:3] 返回的行数为什么不一样？",
        plainSummary: "loc 按标签闭区间取，iloc 按位置左闭右开取。",
        symbolTable: [
          { symbol: "df.loc", meaning: "按标签索引" },
          { symbol: "df.iloc", meaning: "按整数位置索引" },
        ],
        bloomLevel: "应用",
        difficulty: 2,
        stage: 2,
      },
      {
        id: `${courseId}:n03`,
        canonicalKey: null,
        name: "缺失值处理",
        definition: "识别、填充或丢弃 NaN 缺失值。",
        hook: "把空值填成 0 和直接删行，哪个更危险？",
        plainSummary: "先弄清为什么缺，再决定补还是删。",
        symbolTable: [{ symbol: "df.isna()", meaning: "返回缺失值布尔掩码" }],
        bloomLevel: "应用",
        difficulty: 2,
        stage: 2,
      },
      {
        id: `${courseId}:n04`,
        canonicalKey: null,
        name: "分组聚合 GroupBy",
        definition: "按分组键拆分-应用-合并计算统计量。",
        hook: "一行 groupby 顶十层嵌套 for 循环。",
        plainSummary: "按类别分堆，每堆各算一次平均值/总数。",
        symbolTable: [{ symbol: "df.groupby()", meaning: "分组聚合入口" }],
        bloomLevel: "分析",
        difficulty: 3,
        stage: 3,
      },
      {
        id: `${courseId}:n05`,
        canonicalKey: null,
        name: "数据透视与可视化",
        definition: "将聚合结果映射为透视表与统计图表。",
        hook: "同样的均值，换张图就能暴露双峰陷阱。",
        plainSummary: "把汇总表变成一眼能看懂趋势的图。",
        symbolTable: [{ symbol: "df.pivot_table()", meaning: "生成透视表" }],
        bloomLevel: "评价",
        difficulty: 3,
        stage: 4,
      },
    ],
    edges: [
      { from: `${courseId}:n01`, to: `${courseId}:n02`, type: "前置依赖" },
      { from: `${courseId}:n01`, to: `${courseId}:n03`, type: "前置依赖" },
      { from: `${courseId}:n02`, to: `${courseId}:n04`, type: "前置依赖" },
      { from: `${courseId}:n03`, to: `${courseId}:n04`, type: "前置依赖" },
      { from: `${courseId}:n04`, to: `${courseId}:n05`, type: "前置依赖" },
      { from: `${courseId}:n02`, to: `${courseId}:n03`, type: "对比" },
    ],
    ...overrides,
  };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// ============================================================================
// Unit Tests
// ============================================================================

await test("Local date math across month, year, and leap day", () => {
  assert.equal(isValidDateString("2024-02-29"), true);
  assert.equal(isValidDateString("2025-02-29"), false);
  assert.equal(isValidDateString("2026-13-01"), false);
  assert.equal(addLocalDays("2024-02-28", 1), "2024-02-29");
  assert.equal(addLocalDays("2024-02-29", 1), "2024-03-01");
  assert.equal(addLocalDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addLocalDays("2026-01-01", -1), "2025-12-31");
  assert.equal(diffLocalDays("2027-01-02", "2026-12-30"), 3);
  assert.equal(diffLocalDays("2026-12-20", "2026-12-30"), -10);
});

await test("SM-2 exact formulas, multi-step interval, and 1.30 floor", () => {
  const today = "2026-12-30";
  const r5 = computeSm2Update(null, 5, today);
  assert.equal(r5.nextItem.easeFactor, 2.6);
  assert.equal(r5.nextItem.repetitions, 1);
  assert.equal(r5.nextItem.intervalDays, 1);
  assert.equal(r5.nextItem.nextReviewAt, "2026-12-31");
  assert.equal(r5.nextItem.medal, "bronze");

  const r4 = computeSm2Update(null, 4, today);
  assert.equal(r4.nextItem.easeFactor, 2.5);
  assert.equal(r4.nextItem.medal, "bronze");

  const r3 = computeSm2Update(null, 3, today);
  assert.equal(r3.nextItem.easeFactor, 2.36);
  assert.equal(r3.nextItem.repetitions, 1);
  assert.equal(r3.nextItem.intervalDays, 1);
  assert.equal(r3.nextItem.medal, "bronze");

  const r2 = computeSm2Update(null, 2, today);
  assert.equal(r2.nextItem.easeFactor, 2.18);
  assert.equal(r2.nextItem.repetitions, 0);
  assert.equal(r2.nextItem.intervalDays, 1);
  assert.equal(r2.nextItem.medal, "none");

  const r1 = computeSm2Update(null, 1, today);
  assert.equal(r1.nextItem.easeFactor, 1.96);
  assert.equal(r1.nextItem.repetitions, 0);
  assert.equal(r1.nextItem.intervalDays, 1);

  // Progression: n=1 -> n=2 (6d, silver) -> n=3 (round(6*EF'), gold)
  const s2 = computeSm2Update(r5.nextItem, 5, "2026-12-31");
  assert.equal(s2.nextItem.repetitions, 2);
  assert.equal(s2.nextItem.intervalDays, 6);
  assert.equal(s2.nextItem.easeFactor, 2.7);
  assert.equal(s2.nextItem.medal, "silver");

  const s3 = computeSm2Update(s2.nextItem, 4, "2027-01-06");
  assert.equal(s3.nextItem.repetitions, 3);
  assert.equal(s3.nextItem.intervalDays, Math.round(6 * 2.7));
  assert.equal(s3.nextItem.medal, "gold");

  // Medal never downgrades even on q=1; EF floors at 1.3
  let cur = s3.nextItem;
  for (let i = 0; i < 6; i++) {
    cur = computeSm2Update(cur, 1, "2027-01-10").nextItem;
  }
  assert.equal(cur.easeFactor, 1.3);
  assert.equal(cur.repetitions, 0);
  assert.equal(cur.intervalDays, 1);
  assert.equal(cur.medal, "gold");
});

await test("courseId path traversal and illegal character rejection", () => {
  for (const bad of ["../evil", "a/b", "a\\b", "PyData", "-leading", "", "a".repeat(65), "foo bar", "a..b"]) {
    assert.throws(() => assertValidCourseId(bad), /非法 courseId/);
  }
  assert.equal(assertValidCourseId("py-data-2026"), "py-data-2026");
  assert.equal(assertValidCourseId("a"), "a");
});

await test("Graph validation: cycle, self-loop, dangling ref, forbidden relation, stage inversion & normalizeStages", () => {
  // Forbidden edge type
  const forbidden = makeSampleGraph("test-course");
  forbidden.edges.push({ from: "test-course:n01", to: "test-course:n04", type: "相关" });
  const rForb = validateCourseGraph(forbidden);
  assert.equal(rForb.valid, false);
  assert.ok(rForb.errors.some((e) => e.includes("禁用关系词")));

  // Dangling prerequisite
  const dangling = makeSampleGraph("test-course");
  dangling.edges.push({ from: "test-course:n99", to: "test-course:n01", type: "前置依赖" });
  const rDang = validateCourseGraph(dangling);
  assert.equal(rDang.valid, false);
  assert.ok(rDang.errors.some((e) => e.includes("悬空引用")));

  // Cycle in 前置依赖
  const cyclic = makeSampleGraph("test-course");
  cyclic.edges.push({ from: "test-course:n05", to: "test-course:n01", type: "前置依赖" });
  const rCyc = validateCourseGraph(cyclic);
  assert.equal(rCyc.valid, false);
  assert.ok(rCyc.errors.some((e) => e.includes("环路")));

  // Self-loop
  const selfLoop = makeSampleGraph("test-course");
  selfLoop.edges.push({ from: "test-course:n01", to: "test-course:n01", type: "前置依赖" });
  const rSelf = validateCourseGraph(selfLoop);
  assert.equal(rSelf.valid, false);
  assert.ok(rSelf.errors.some((e) => e.includes("自环")));

  // Stage inversion rejected by default
  const inverted = makeSampleGraph("test-course");
  inverted.nodes[0].stage = 3; // n01 (stage 3) -> n02 (stage 2)
  const rInv = validateCourseGraph(inverted, { normalizeStages: false });
  assert.equal(rInv.valid, false);
  assert.ok(rInv.stageConflicts.length > 0);

  // Stage inversion auto-fixed when normalizeStages: true
  const rNorm = validateCourseGraph(inverted, { normalizeStages: true });
  assert.equal(rNorm.valid, true);
  assert.ok(rNorm.stageChanges.length > 0);
  const byId = new Map(rNorm.graph.nodes.map((n) => [n.id, n]));
  for (const e of rNorm.graph.edges.filter((x) => x.type === "前置依赖")) {
    assert.ok(byId.get(e.from).stage <= byId.get(e.to).stage);
  }
});

await test("Submission: lowest q merge, q=0 skip, missing nodeId rejection, idempotency, and dual-write partial failure recovery", () => {
  const dir = makeTempDir();
  const now = new Date(2026, 11, 30, 10, 0, 0); // local 2026-12-30
  try {
    const up = handleCourseUpsertGraph(dir, { graph: makeSampleGraph("py-data") }, now);
    assert.equal(up.ok, true);

    // Save pending questions
    const saved = handleQuizSavePending(
      dir,
      {
        items: [
          {
            questionId: "q-01",
            courseId: "py-data",
            nodeIds: ["py-data:n01"],
            promptSummary: "DataFrame 维度",
            questionText: "df.shape 返回什么？",
            options: ["A. 行数", "B. (行数, 列数)"],
            rubric: "正确答案 B",
            source: "stage_exam",
            status: "open",
          },
          {
            questionId: "q-02",
            courseId: "py-data",
            nodeIds: ["py-data:n02"],
            promptSummary: "loc vs iloc",
            source: "self_check",
            status: "open",
          },
        ],
      },
      now
    );
    assert.equal(saved.createdCount, 2);

    // Reject missing nodeId cleanly
    assert.throws(() => {
      handleMasterySubmitResults(
        dir,
        {
          courseId: "py-data",
          submissionId: "bad-node-sub",
          results: [{ nodeId: "py-data:does-not-exist", q: 4 }],
        },
        now
      );
    }, /不存在于课程/);

    // Same batch multi-question takes lowest q; q=0 skipped
    const sub1 = handleMasterySubmitResults(
      dir,
      {
        courseId: "py-data",
        submissionId: "sub-001",
        results: [
          { nodeId: "py-data:n01", q: 5 },
          { nodeId: "py-data:n01", q: 3 },
          { nodeId: "py-data:n02", q: 2 },
          { nodeId: "py-data:n03", q: 0 },
        ],
        resolvedQuestionIds: ["q-01"],
      },
      now
    );
    assert.equal(sub1.ok, true);
    assert.equal(sub1.partialSuccess, false);
    assert.equal(sub1.reviewedOn, "2026-12-30");
    assert.deepEqual(sub1.skippedNodeIds, ["py-data:n03"]);
    const u1 = sub1.updates.find((u) => u.nodeId === "py-data:n01");
    assert.equal(u1.q, 3);
    assert.equal(u1.tookLowest, true);
    assert.equal(u1.nextEF, 2.36);
    assert.equal(u1.nextMedal, "bronze");
    const u2 = sub1.updates.find((u) => u.nodeId === "py-data:n02");
    assert.equal(u2.q, 2);
    assert.equal(u2.nextEF, 2.18);
    assert.equal(u2.nextN, 0);
    assert.equal(u2.nextMedal, "none");

    // Duplicate submissionId rejected
    const dup = handleMasterySubmitResults(
      dir,
      {
        courseId: "py-data",
        submissionId: "sub-001",
        results: [{ nodeId: "py-data:n01", q: 5 }],
      },
      now
    );
    assert.equal(dup.ok, false);
    assert.equal(dup.duplicate, true);

    // Dual-write partial failure simulation (progress succeeds, pending write fails)
    const partial = handleMasterySubmitResults(
      dir,
      {
        courseId: "py-data",
        submissionId: "sub-002",
        results: [{ nodeId: "py-data:n01", q: 5 }],
        resolvedQuestionIds: ["q-02"],
      },
      now,
      {
        writePending: () => {
          throw new Error("simulated disk error on pending.json");
        },
      }
    );
    assert.equal(partial.ok, true);
    assert.equal(partial.partialSuccess, true);
    assert.deepEqual(partial.unresolvedQuestionIds, ["q-02"]);

    // Verify q-02 is still open, then recover idempotently via quiz_save_pending
    assert.equal(handleQuizListPending(dir, { courseId: "py-data", status: "open" }, now).count, 1);
    const recover = handleQuizSavePending(
      dir,
      { items: [{ questionId: "q-02", status: "answered" }] },
      now
    );
    assert.equal(recover.updatedCount, 1);
    assert.equal(handleQuizListPending(dir, { courseId: "py-data", status: "open" }, now).count, 0);
    assert.equal(handleQuizListPending(dir, { courseId: "py-data", status: "answered" }, now).count, 2);
  } finally {
    rmSafe(dir);
  }
});

await test("Weights cap 3.0, probe pool 10%-20%, forward & reverse fallback, orphan progress filtering", () => {
  const dir = makeTempDir();
  const now = new Date(2026, 11, 30, 10, 0, 0); // 2026-12-30
  try {
    handleCourseUpsertGraph(dir, { graph: makeSampleGraph("py-data"), autoExportView: false }, now);

    // Seed progress including 1 orphan record
    const progressPath = path.join(dir, "progress.json");
    fs.writeFileSync(
      progressPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          updatedAt: "2026-12-30",
          recentSubmissionIds: [],
          items: {
            "py-data:n01": {
              repetitions: 1,
              easeFactor: 2.5,
              intervalDays: 1,
              lastReviewedAt: "2026-12-28",
              nextReviewAt: "2026-12-29",
              lastQuality: 4,
              totalAttempts: 1,
              medal: "bronze",
            },
            "py-data:n02": {
              repetitions: 0,
              easeFactor: 1.8,
              intervalDays: 1,
              lastReviewedAt: "2026-12-21",
              nextReviewAt: "2026-12-22",
              lastQuality: 2,
              totalAttempts: 2,
              medal: "none",
            },
            "py-data:n03": {
              repetitions: 3,
              easeFactor: 2.6,
              intervalDays: 16,
              lastReviewedAt: "2026-12-24",
              nextReviewAt: "2027-01-09",
              lastQuality: 5,
              totalAttempts: 3,
              medal: "gold",
            },
            "py-data:orphan-99": {
              repetitions: 2,
              easeFactor: 2.5,
              intervalDays: 6,
              lastReviewedAt: "2026-12-20",
              nextReviewAt: "2026-12-26",
              lastQuality: 4,
              totalAttempts: 2,
              medal: "silver",
            },
          },
        },
        null,
        2
      ),
      "utf8"
    );

    const ov = handleCourseGetOverview(dir, { courseId: "py-data" }, now);
    assert.equal(ov.totalNodes, 5);
    assert.equal(ov.dueCount, 2); // n01 & n02 (orphan ignored!)
    assert.equal(ov.backlogCount, 1); // n02 only (8 days >= max(7,1))
    assert.equal(ov.orphanProgressCount, 1);
    // Ensure orphan was NOT deleted from progress.json
    const rawAfter = JSON.parse(fs.readFileSync(progressPath, "utf8"));
    assert.ok(rawAfter.items["py-data:orphan-99"]);

    // Weights with totalQuestions = 10 -> probe target 1 (10%-20%)
    const w = handleExamComputeWeights(dir, { courseId: "py-data", totalQuestions: 10 }, now);
    const n01 = w.mainPool.find((x) => x.nodeId === "py-data:n01");
    const n02 = w.mainPool.find((x) => x.nodeId === "py-data:n02");
    const n04 = w.mainPool.find((x) => x.nodeId === "py-data:n04");
    assert.equal(n01.weight, 2.0);
    assert.equal(n02.weight, 3.0);
    assert.equal(n04.weight, 1.0);
    assert.equal(w.probePool.length, 1);
    assert.equal(w.probePool[0].nodeId, "py-data:n03");
    assert.equal(w.probeTargetCount, 1);

    // Forward fallback when totalQuestions < 5
    const wSmall = handleExamComputeWeights(dir, { courseId: "py-data", totalQuestions: 4 }, now);
    assert.equal(wSmall.fallbackMode, "total_below_5");
    assert.equal(wSmall.probeTargetCount, 0);

    // Reverse fallback when ALL target nodes are in probe pool
    const wRev = handleExamComputeWeights(
      dir,
      { courseId: "py-data", nodeIds: ["py-data:n03"], totalQuestions: 3 },
      now
    );
    assert.equal(wRev.fallbackMode, "probe_as_main");
    assert.equal(wRev.probeTargetCount, 3);
    assert.deepEqual(wRev.recommendedOrder, ["py-data:n03"]);

    // Recommend next returns 1 review (n02 backlog highest) + 1 unlocked new (n04? wait n02 medal=none blocks n04!)
    const rec = handleStudyRecommendNext(dir, { courseId: "py-data" }, now);
    assert.equal(rec.review.nodeId, "py-data:n02");
    assert.equal(rec.newNode, null);
    assert.ok(rec.newFallbackReason.includes("锁定"));
  } finally {
    rmSafe(dir);
  }
});

await test("Corruption recovery: progress.json & pending.json backup+rebuild; course JSON preserved untouched", () => {
  const dir = makeTempDir();
  const now = new Date(2026, 11, 30, 10, 0, 0);
  try {
    handleCourseUpsertGraph(dir, { graph: makeSampleGraph("py-data"), autoExportView: false }, now);

    // 1. Corrupt progress.json (missing medal & EF < 1.3)
    const pPath = path.join(dir, "progress.json");
    fs.writeFileSync(
      pPath,
      JSON.stringify({
        schemaVersion: 1,
        updatedAt: "2026-12-30",
        recentSubmissionIds: [],
        items: {
          "py-data:n01": {
            repetitions: 1,
            easeFactor: 1.1,
            intervalDays: 1,
            totalAttempts: 1,
          },
        },
      }),
      "utf8"
    );

    const ov = handleCourseGetOverview(dir, { courseId: "py-data" }, now);
    assert.ok(ov.warnings.length >= 1);
    const rebuilt = JSON.parse(fs.readFileSync(pPath, "utf8"));
    assert.deepEqual(rebuilt.items, {});
    const baks = fs.readdirSync(path.join(dir, "backups"));
    assert.ok(baks.some((f) => f.startsWith("progress.json.bak.")));

    // 2. Corrupt pending.json (invalid JSON)
    const pendPath = path.join(dir, "pending.json");
    fs.writeFileSync(pendPath, "{broken-json", "utf8");
    const listRes = handleQuizListPending(dir, { courseId: "py-data" }, now);
    assert.ok(listRes.warnings.length >= 1);
    assert.equal(listRes.count, 0);
    const baks2 = fs.readdirSync(path.join(dir, "backups"));
    assert.ok(baks2.some((f) => f.startsWith("pending.json.bak.")));

    // 3. Corrupt course JSON MUST NOT be overwritten or emptied
    const cPath = path.join(dir, "courses", "py-data.json");
    const corruptedText = "{CORRUPTED_COURSE_DATA";
    fs.writeFileSync(cPath, corruptedText, "utf8");
    assert.throws(() => handleCourseGetOverview(dir, { courseId: "py-data" }, now), /严禁自动重建/);
    assert.equal(fs.readFileSync(cPath, "utf8"), corruptedText);
  } finally {
    rmSafe(dir);
  }
});

await test("Offline HTML export: zero external links, JSON escaping (\\u003c, \\u2028, \\u2029), no inline onclick", () => {
  const dir = makeTempDir();
  const now = new Date(2026, 11, 30, 10, 0, 0);
  try {
    // Verify escape helper directly
    const escaped = escapeJsonForHtml({ a: "</script>", b: "x\u2028y\u2029z" });
    assert.ok(escaped.includes("\\u003c/script>"));
    assert.ok(escaped.includes("\\u2028"));
    assert.ok(escaped.includes("\\u2029"));
    assert.ok(!escaped.includes("</script>"));

    handleCourseUpsertGraph(dir, { graph: makeSampleGraph("py-data"), autoExportView: false }, now);
    const exp = handleGraphExportView(dir, { courseId: "py-data" }, now);
    assert.equal(exp.ok, true);
    const html = fs.readFileSync(exp.viewPath, "utf8");

    // Extract embedded JSON
    const m = html.match(/<script id="talent-tree-data" type="application\/json">([\s\S]*?)<\/script>/);
    assert.ok(m, "embedded JSON script tag must exist");
    const rawJson = m[1];
    assert.ok(!rawJson.includes("<script>alert(1)</script>"));
    assert.ok(rawJson.includes("\\u003cscript>alert(1)\\u003c/script>"));
    assert.ok(rawJson.includes("\\u2028"));
    assert.ok(rawJson.includes("\\u2029"));
    const parsed = JSON.parse(rawJson);
    assert.equal(parsed.nodes[1].name, "索引与切片 <script>alert(1)</script>");

    // Zero inline event handlers
    assert.ok(!/\bonclick\s*=/i.test(html), "no inline onclick allowed");
    assert.ok(!/<link\b/i.test(html), "no external link tag allowed");
    assert.ok(!/<script[^>]*\bsrc\s*=/i.test(html), "no external script src allowed");
    assert.ok(!/@import\b/i.test(html), "no CSS @import allowed");
    assert.ok(!/\bfetch\s*\(/i.test(html), "no fetch() allowed");
    assert.ok(!/XMLHttpRequest/i.test(html), "no XMLHttpRequest allowed");

    // Only URL-like string allowed is SVG XML namespace URI
    const urls = html.match(/https?:\/\/[^\s"'<>]+/gi) || [];
    for (const u of urls) {
      assert.equal(u, "http://www.w3.org/2000/svg");
    }
  } finally {
    rmSafe(dir);
  }
});

// ============================================================================
// Real Stdio Subprocess E2E Smoke Test (NDJSON)
// ============================================================================

await test("Real stdio MCP subprocess E2E: initialize -> initialized -> tools/list -> tools/call", async () => {
  const dir = makeTempDir("study-arch-e2e-");
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, AGY_STUDY_DATA_DIR: dir },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stderrBuf = "";
  child.stderr.on("data", (chunk) => {
    stderrBuf += chunk.toString("utf8");
  });

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  let parseErrors = 0;

  rl.on("line", (line) => {
    assert.ok(!line.startsWith("Content-Length:"), "must use NDJSON, NOT Content-Length");
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      parseErrors += 1;
      return;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });

  function send(msg) {
    child.stdin.write(JSON.stringify(msg) + "\n");
  }

  function request(id, method, params = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}`)), 5000);
      pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
      });
      send({ jsonrpc: "2.0", id, method, params });
    });
  }

  try {
    const init = await request(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "smoke-test", version: "1.0.0" },
    });
    assert.equal(init.result.serverInfo.name, "study-architect-engine");

    // Notification (no response expected)
    send({ jsonrpc: "2.0", method: "notifications/initialized" });

    const list = await request(2, "tools/list");
    const toolNames = list.result.tools.map((t) => t.name).sort();
    assert.deepEqual(toolNames, [
      "course_get_overview",
      "course_upsert_graph",
      "exam_compute_weights",
      "graph_export_view",
      "mastery_submit_results",
      "quiz_list_pending",
      "quiz_save_pending",
      "study_recommend_next",
    ]);

    const callToolRpc = async (id, name, args) => {
      const resp = await request(id, "tools/call", { name, arguments: args });
      const text = resp.result.content[0].text;
      return { isError: resp.result.isError, data: JSON.parse(text) };
    };

    // Upsert course
    const up = await callToolRpc(3, "course_upsert_graph", { graph: makeSampleGraph("smoke-e2e") });
    assert.equal(up.isError, false);
    assert.equal(up.data.ok, true);
    assert.ok(fs.existsSync(up.data.view.viewPath));

    // Overview
    const ov = await callToolRpc(4, "course_get_overview", { courseId: "smoke-e2e" });
    assert.equal(ov.isError, false);
    assert.equal(ov.data.totalNodes, 5);
    assert.equal(ov.data.availableNewNodes, 1);

    // Save & list pending
    const qs = await callToolRpc(5, "quiz_save_pending", {
      items: [
        {
          questionId: "e2e-q1",
          courseId: "smoke-e2e",
          nodeIds: ["smoke-e2e:n01"],
          promptSummary: "测试原题恢复",
          questionText: "df.shape 返回类型？",
          options: ["A. list", "B. tuple"],
          rubric: "正确答案 B",
          source: "self_check",
        },
      ],
    });
    assert.equal(qs.isError, false);
    const ql = await callToolRpc(6, "quiz_list_pending", { courseId: "smoke-e2e" });
    assert.equal(ql.data.count, 1);
    assert.equal(ql.data.items[0].questionText, "df.shape 返回类型？");

    // Weights & recommend
    const wt = await callToolRpc(7, "exam_compute_weights", { courseId: "smoke-e2e", totalQuestions: 6 });
    assert.equal(wt.isError, false);
    assert.equal(wt.data.fallbackMode, "no_probe_pool");

    const rec = await callToolRpc(8, "study_recommend_next", { courseId: "smoke-e2e" });
    assert.equal(rec.isError, false);
    assert.equal(rec.data.newNode.nodeId, "smoke-e2e:n01");

    // Submit mastery & check duplicate rejection
    const ms = await callToolRpc(9, "mastery_submit_results", {
      courseId: "smoke-e2e",
      submissionId: "e2e-sub-1",
      results: [{ nodeId: "smoke-e2e:n01", q: 5 }],
      resolvedQuestionIds: ["e2e-q1"],
    });
    assert.equal(ms.isError, false);
    assert.equal(ms.data.updates[0].nextEF, 2.6);

    const msDup = await callToolRpc(10, "mastery_submit_results", {
      courseId: "smoke-e2e",
      submissionId: "e2e-sub-1",
      results: [{ nodeId: "smoke-e2e:n01", q: 5 }],
    });
    assert.equal(msDup.isError, true);
    assert.equal(msDup.data.duplicate, true);

    // Export view
    const exp = await callToolRpc(11, "graph_export_view", { courseId: "smoke-e2e" });
    assert.equal(exp.isError, false);
    assert.equal(exp.data.openPendingCount, 0);

    // Close stdin and wait for clean exit
    child.stdin.end();
    await new Promise((resolve) => child.once("exit", resolve));
    assert.equal(parseErrors, 0, "stdout must contain only valid NDJSON");
    assert.equal(stderrBuf.includes("Parse error"), false);
  } finally {
    rl.close();
    child.kill();
    rmSafe(dir);
  }
});

console.log(`\nALL ${passed} TESTS PASSED.`);
