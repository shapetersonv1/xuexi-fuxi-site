/* 道生一 · 学习进度存档规范化与双端合并（零依赖纯函数，可被 Node 单元测试直接覆盖）
 * 设计不变量：
 *   1. 任何损坏/旧 schema/手工导入的存档都必须恢复为可预测结构，绝不抛错拖垮启动。
 *   2. 正式考期以 manifest 为唯一权威；examDates 只是旧版兼容镜像，examDateOverrides 才是显式改期。
 *   3. 双端合并不得整档覆盖：任一端的学习成果都必须保留，计数器只增不减。
 *   4. 存档来源不可信：__proto__ / constructor / prototype 一律丢弃，绝不写入对象原型链。
 */
(function (global) {
  "use strict";

  const OBJECT_KEYS = [
    "examDates", "examDateOverrides", "planTaskDone", "focusMinutesByDate", "newCardsByDate",
    "scheduleDone", "cards", "mockBest", "mockDrafts", "bonusState", "quizAnswers",
    "quizChecked", "quizDrafts", "drillProgress", "wrongBook",
  ];
  const DANGEROUS_KEYS = ["__proto__", "constructor", "prototype"];

  function asRecord(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  // JSON.parse 会把 "__proto__" 变成自身属性；若再经 Object.assign 复制就会触发原型 setter。
  function safeAssign(target, ...sources) {
    for (const source of sources) {
      if (!source || typeof source !== "object" || Array.isArray(source)) continue;
      for (const key of Object.keys(source)) {
        if (DANGEROUS_KEYS.includes(key)) continue;
        target[key] = source[key];
      }
    }
    return target;
  }

  function cloneRecord(...sources) {
    return safeAssign({}, ...sources);
  }

  // 数组/标量一律视为结构错误：不得把 ["t1","t2"] 变成 {'0':'t1'} 这类伪造键。
  function plainClone(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return cloneRecord(value);
  }

  function parseDate(value) {
    const m = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
    const d = new Date(year, month - 1, day);
    return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day ? d : null;
  }

  function defaultProgress() {
    return {
      updatedAt: 0,
      theme: "warm",
      font: "md",
      lastCourse: "ai_env_innovation",
      lastView: "dashboard",
      examDate: "",
      examDates: {},
      examDateOverrides: {},
      planTaskDone: {},
      focusMinutesByDate: {},
      newCardsByDate: {},
      scheduleDone: {},
      cards: {},
      mockBest: {},
      mockDrafts: {},
      bonusState: {},
      quizAnswers: {},
      quizChecked: {},
      quizDrafts: {},
      drillProgress: {},
      wrongBook: {},
    };
  }

  function normalizeProgress(raw) {
    const merged = safeAssign(defaultProgress(), asRecord(raw));
    for (const key of OBJECT_KEYS) merged[key] = plainClone(merged[key]);
    merged.updatedAt = Number.isFinite(Number(merged.updatedAt)) ? Number(merged.updatedAt) : 0;
    if (!["warm", "light", "dark"].includes(merged.theme)) merged.theme = "warm";
    if (!["sm", "md", "lg"].includes(merged.font)) merged.font = "md";
    for (const key of ["focusMinutesByDate", "newCardsByDate"]) {
      merged[key] = Object.fromEntries(Object.entries(merged[key]).map(([day, value]) => {
        const num = Number(value);
        return [day, Number.isFinite(num) ? Math.max(0, num) : 0];
      }));
    }
    for (const key of ["cards", "mockBest", "mockDrafts", "drillProgress", "wrongBook"]) {
      merged[key] = Object.fromEntries(Object.entries(merged[key]).filter(([, value]) => value && typeof value === "object" && !Array.isArray(value)));
    }
    // FSRS 记录直接驱动调度与统计，数值字段必须为有限数；脏数据一律退回“新卡”，不得冒充已复习。
    merged.cards = Object.fromEntries(Object.entries(merged.cards).map(([id, rec]) => {
      const num = (value, fallback) => {
        const n = Number(value);
        return Number.isFinite(n) ? n : fallback;
      };
      const rating = Math.round(num(rec.lastRating, 0));
      const last = num(rec.last, 0);
      const interval = Math.max(0, num(rec.interval, 0));
      return [id, cloneRecord(rec, {
        reps: Math.max(0, Math.round(num(rec.reps, 0))),
        lapses: Math.max(0, Math.round(num(rec.lapses, 0))),
        interval,
        ease: Math.max(1.3, num(rec.ease, 2.3)),
        s: Math.max(0, num(rec.s, 0)),
        d: Math.min(10, Math.max(1, num(rec.d, 5))),
        last,
        dueAt: Number.isFinite(Number(rec.dueAt)) && Number(rec.dueAt) > 0 ? Number(rec.dueAt) : (last ? last + interval * 86400000 : 0),
        lastRating: [1, 2, 3, 4].includes(rating) ? rating : 0,
      })];
    }));
    merged.wrongBook = Object.fromEntries(Object.entries(merged.wrongBook).map(([key, rec]) => [key, cloneRecord(rec, {
      id: String(rec.id || key),
      courseId: String(rec.courseId || ""),
      courseName: String(rec.courseName || "未命名课程"),
      source: String(rec.source || "学习记录"),
      stem: String(rec.stem || rec.title || ""),
      answer_md: String(rec.answer_md || ""),
      explanation_md: String(rec.explanation_md || ""),
      note: String(rec.note || ""),
    })]));
    return merged;
  }

  function mergeProgress(localRaw, remoteRaw) {
    const a = normalizeProgress(localRaw);
    const b = normalizeProgress(remoteRaw);
    // newer = 最近一次操作端；older 只提供不冲突的数据。
    const swap = (Number(b.updatedAt) || 0) > (Number(a.updatedAt) || 0);
    const newer = swap ? b : a;
    const older = swap ? a : b;
    const merged = normalizeProgress(newer);
    merged.updatedAt = Math.max(Number(a.updatedAt) || 0, Number(b.updatedAt) || 0);

    // 打卡/清单集：任一端完成即完成（取消需同端主动删除后再同步，避免离线端误回退）。
    for (const key of ["planTaskDone", "scheduleDone", "quizChecked", "drillProgress", "bonusState", "mockDrafts"]) {
      merged[key] = cloneRecord(older[key], newer[key]);
    }
    // 主观草稿：空串不得覆盖另一端的真实作答。
    for (const key of ["quizAnswers", "quizDrafts"]) {
      const out = cloneRecord(older[key]);
      for (const [id, value] of Object.entries(newer[key])) {
        const filled = Array.isArray(value) ? value.length > 0 : Boolean(String(value || "").trim());
        if (filled) out[id] = value;
        else if (out[id] === undefined) out[id] = value;
      }
      merged[key] = out;
    }
    // 计数器：完成量取较大值，避免两端分别记录后互相回退。
    for (const key of ["focusMinutesByDate", "newCardsByDate"]) {
      const out = cloneRecord(newer[key]);
      for (const [day, value] of Object.entries(older[key])) out[day] = Math.max(Number(out[day]) || 0, Number(value) || 0);
      merged[key] = out;
    }
    // FSRS 记录按 last 取胜者，保证间隔/稳定性单调前进。
    const cards = cloneRecord(older.cards);
    for (const [id, rec] of Object.entries(newer.cards)) {
      if (!cards[id] || Number(rec.last) >= Number(cards[id].last)) cards[id] = rec;
    }
    merged.cards = cards;
    // 错题本：并集；同题保留较新内容与较早收录时间。
    const wrong = cloneRecord(older.wrongBook);
    for (const [id, rec] of Object.entries(newer.wrongBook)) {
      const prev = wrong[id];
      wrong[id] = prev
        ? cloneRecord(prev, rec, { note: rec.note || prev.note, addedAt: prev.addedAt || rec.addedAt })
        : rec;
    }
    merged.wrongBook = wrong;
    // 模考：最高分取大，历史去重并保留最近 10 次。
    const best = cloneRecord(older.mockBest);
    for (const [cid, rec] of Object.entries(newer.mockBest)) {
      const prev = best[cid];
      const history = [...new Set([...((prev && prev.history) || []), ...(rec.history || [])])].slice(-10);
      const top = !prev || Number(rec.score) >= Number(prev.score) ? rec : prev;
      best[cid] = cloneRecord(top, {
        score: Math.max(Number(rec.score) || 0, Number(prev && prev.score) || 0),
        history,
      });
    }
    merged.mockBest = best;
    // 显式改期：较近操作端优先，仅补入另一端合法且本地缺失的日期。
    for (const [cid, value] of Object.entries(older.examDateOverrides)) {
      if (!merged.examDateOverrides[cid] && parseDate(value)) merged.examDateOverrides[cid] = value;
    }
    return merged;
  }

  const api = { OBJECT_KEYS, DANGEROUS_KEYS, asRecord, safeAssign, parseDate, defaultProgress, normalizeProgress, mergeProgress };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.StudyProgress = api;
})(typeof window !== "undefined" ? window : globalThis);
