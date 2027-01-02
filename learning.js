/* 道生一 · 学习闭环数据契约与纯函数
 * 事实记录与掌握判断分离：这里保存学习事件，不用“看过/做过”冒充掌握。
 * 浏览器：window.StudyLoop；Node：module.exports。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.StudyLoop = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const VERSION = 1;
  const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const RESULTS = new Set(["correct", "incorrect", "partial", "uncertain", "ungraded"]);
  const MODES = new Set(["diagnostic", "selftest", "review", "retest", "mock"]);
  const MAX_ATTEMPTS = 5000;
  const MAX_EVENTS = 6000;

  function dict(value) {
    const out = Object.create(null);
    if (!value || typeof value !== "object" || Array.isArray(value)) return out;
    for (const [key, item] of Object.entries(value)) {
      if (!BLOCKED_KEYS.has(key)) out[key] = item;
    }
    return out;
  }

  function text(value, max = 4000) {
    return value === null || value === undefined ? "" : String(value).slice(0, max);
  }

  function finite(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function iso(value) {
    const raw = text(value, 80);
    if (!raw || !Number.isFinite(Date.parse(raw))) return "";
    return new Date(raw).toISOString();
  }

  function nowIso(value) {
    return iso(value) || new Date().toISOString();
  }

  function safeArray(value, limit = MAX_EVENTS) {
    return Array.isArray(value) ? value.slice(-limit) : [];
  }

  function defaults() {
    return {
      version: VERSION,
      updatedAt: "",
      revision: 0,
      settings: {
        dailyMinutes: 240,
        newPointsPerDay: 12,
        updatedAt: "",
      },
      reviewCards: Object.create(null),
      attempts: [],
      events: [],
      wrongBook: Object.create(null),
      diagnostics: Object.create(null),
      tasksDone: Object.create(null),
      mockRuns: Object.create(null),
      migrations: Object.create(null),
    };
  }

  function normalizeAttempt(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = text(raw.id, 180);
    const courseId = text(raw.courseId, 100);
    const itemId = text(raw.itemId, 240);
    if (!id || !courseId || !itemId) return null;
    const result = RESULTS.has(raw.result) ? raw.result : "ungraded";
    const itemType = text(raw.itemType || "question", 40);
    const numericRating = Number(raw.rating);
    const rating = Number.isInteger(numericRating) && numericRating >= 1 && numericRating <= 4 ? numericRating : 0;
    const answerStatus = text(raw.answerStatus, 120);
    let verification = text(raw.verification || (result === "ungraded" ? "none" : "self_reported"), 60);
    let verifiedResult = result;
    if (["textbook_question_no_published_answer", "no_fixed_answer"].includes(answerStatus) && verification === "answer_key") {
      verifiedResult = "ungraded";
      verification = "none";
    }
    const defaultKey = itemType === "review_point" ? `review:${courseId}/${itemId}` : `${courseId}/${itemId}`;
    const setMode = text(raw.setMode, 60);
    const chapterId = text(raw.chapterId, 100);
    let itemKey = text(raw.itemKey || defaultKey, 500);
    // 修复早期公网导入的短键；已有完整键时绝不按标题猜测或重写映射。
    if (itemType === "question" && itemKey === defaultKey && setMode && chapterId) {
      itemKey = `${courseId}/${setMode}/${chapterId}/${itemId}`;
    }
    return {
      id,
      at: nowIso(raw.at),
      courseId,
      itemId,
      itemKey,
      itemType,
      mode: MODES.has(raw.mode) ? raw.mode : "selftest",
      sessionId: text(raw.sessionId, 180),
      setMode,
      chapterId,
      // 只携带题目数据中已存在的映射；空数组表示没有可靠关联，绝不按题名猜知识点。
      reviewPointIds: [...new Set(safeArray(raw.reviewPointIds, 100).map((x) => text(x, 240)).filter(Boolean))],
      result: verifiedResult,
      verification,
      confidence: Math.max(0, Math.min(3, Math.round(finite(raw.confidence, 0)))),
      rating: verifiedResult === "ungraded" && verification === "none" ? 0 : rating,
      answerStatus,
      sourceKind: text(raw.sourceKind, 100),
      evidenceStatus: text(raw.evidenceStatus, 120),
      durationSec: Math.max(0, Math.min(86400, Math.round(finite(raw.durationSec, 0)))),
      retestOf: text(raw.retestOf, 500),
      note: text(raw.note, 1000),
    };
  }

  function normalizeCard(raw) {
    if (!raw || typeof raw !== "object") return null;
    const last = iso(raw.last);
    const due = iso(raw.due);
    if (!last || !due) return null;
    return {
      due,
      last,
      stability: Math.max(0.1, Math.min(3650, finite(raw.stability, 1))),
      difficulty: Math.max(0, Math.min(1, finite(raw.difficulty, 0.3))),
      reps: Math.max(0, Math.round(finite(raw.reps, 0))),
      lapses: Math.max(0, Math.round(finite(raw.lapses, 0))),
      state: text(raw.state || "new", 30),
      lastRating: Math.max(0, Math.min(4, Math.round(finite(raw.lastRating, 0)))),
    };
  }

  function normalizeWrong(raw) {
    if (!raw || typeof raw !== "object") return null;
    const addedAt = iso(raw.addedAt);
    const updatedAt = iso(raw.updatedAt || raw.lastSeenAt || addedAt);
    if (!addedAt || !updatedAt) return null;
    const lastResult = RESULTS.has(raw.lastResult) ? raw.lastResult : "incorrect";
    const lastFailedAt = iso(raw.lastFailedAt || (["incorrect", "partial", "uncertain"].includes(lastResult) ? updatedAt : addedAt));
    return {
      addedAt,
      updatedAt,
      lastFailedAt,
      lastSeenAt: iso(raw.lastSeenAt || updatedAt),
      resolvedAt: iso(raw.resolvedAt),
      open: raw.open !== false,
      misses: Math.max(0, Math.round(finite(raw.misses, 1))),
      courseId: text(raw.courseId, 100),
      itemId: text(raw.itemId, 240),
      itemType: text(raw.itemType || "question", 40),
      mode: text(raw.mode, 60),
      chapterId: text(raw.chapterId, 100),
      reviewPointIds: [...new Set(safeArray(raw.reviewPointIds, 100).map((x) => text(x, 240)).filter(Boolean))],
      answerStatus: text(raw.answerStatus, 120),
      sourceKind: text(raw.sourceKind, 100),
      successDates: [...new Set(safeArray(raw.successDates, 100).map((x) => text(x, 10)).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)))].sort(),
      lastResult,
    };
  }

  function combineWrongRecords(a, b) {
    const latest = newer(a.updatedAt, b.updatedAt) ? b : a;
    return {
      ...latest,
      addedAt: a.addedAt < b.addedAt ? a.addedAt : b.addedAt,
      lastFailedAt: [a.lastFailedAt, b.lastFailedAt].filter(Boolean).sort().at(-1) || latest.lastFailedAt,
      lastSeenAt: newer(a.lastSeenAt, b.lastSeenAt) ? b.lastSeenAt : a.lastSeenAt,
      misses: Math.max(a.misses, b.misses),
      reviewPointIds: [...new Set([...(a.reviewPointIds || []), ...(b.reviewPointIds || [])])],
      // 无作答明细时采用最新端，宁可少算也不复活最新失败前的成功。
      successDates: [...(latest.successDates || [])],
    };
  }

  function normalizeDiagnostic(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = text(raw.id, 180);
    const courseId = text(raw.courseId, 100);
    const startedAt = iso(raw.startedAt);
    if (!id || !courseId || !startedAt) return null;
    return {
      id,
      courseId,
      startedAt,
      completedAt: iso(raw.completedAt),
      itemIds: [...new Set(safeArray(raw.itemIds, 100).map((x) => text(x, 240)).filter(Boolean))],
      itemKeys: [...new Set(safeArray(raw.itemKeys, 100).map((x) => text(x, 500)).filter(Boolean))],
      note: text(raw.note, 1000),
    };
  }

  function normalize(input) {
    const base = defaults();
    const raw = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    base.updatedAt = iso(raw.updatedAt);
    base.revision = Math.max(0, Math.round(finite(raw.revision, 0)));
    const settings = dict(raw.settings);
    base.settings.dailyMinutes = Math.max(20, Math.min(1440, Math.round(finite(settings.dailyMinutes, 240))));
    base.settings.newPointsPerDay = Math.max(1, Math.min(200, Math.round(finite(settings.newPointsPerDay, 12))));
    base.settings.updatedAt = iso(settings.updatedAt);

    for (const [key, value] of Object.entries(dict(raw.reviewCards))) {
      if (BLOCKED_KEYS.has(key)) continue;
      const card = normalizeCard(value);
      if (card) base.reviewCards[text(key, 500)] = card;
    }
    for (const [key, value] of Object.entries(dict(raw.wrongBook))) {
      if (BLOCKED_KEYS.has(key)) continue;
      const wrong = normalizeWrong(value);
      if (!wrong) continue;
      let wrongKey = text(key, 500);
      const shortKey = `${wrong.courseId}/${wrong.itemId}`;
      if (wrong.itemType === "question" && wrongKey === shortKey && wrong.mode && wrong.chapterId) {
        wrongKey = `${wrong.courseId}/${wrong.mode}/${wrong.chapterId}/${wrong.itemId}`;
      }
      base.wrongBook[wrongKey] = base.wrongBook[wrongKey] ? combineWrongRecords(base.wrongBook[wrongKey], wrong) : wrong;
    }
    for (const [key, value] of Object.entries(dict(raw.diagnostics))) {
      if (BLOCKED_KEYS.has(key)) continue;
      const session = normalizeDiagnostic(value);
      if (session) base.diagnostics[text(key, 180)] = session;
    }
    for (const [key, value] of Object.entries(dict(raw.tasksDone))) {
      if (!BLOCKED_KEYS.has(key) && iso(value)) base.tasksDone[text(key, 300)] = iso(value);
    }
    for (const [key, value] of Object.entries(dict(raw.migrations))) {
      if (!BLOCKED_KEYS.has(key) && iso(value)) base.migrations[text(key, 180)] = iso(value);
    }
    for (const [key, value] of Object.entries(dict(raw.mockRuns))) {
      if (BLOCKED_KEYS.has(key) || !value || typeof value !== "object") continue;
      base.mockRuns[text(key, 180)] = {
        id: text(value.id || key, 180),
        courseId: text(value.courseId, 100),
        startedAt: iso(value.startedAt),
        submittedAt: iso(value.submittedAt),
        durationMin: Math.max(1, Math.min(720, Math.round(finite(value.durationMin, 120)))),
        setMode: text(value.setMode || "mock_practice", 60),
        itemKeys: [...new Set(safeArray(value.itemKeys, 300).map((x) => text(x, 500)).filter(Boolean))],
      };
    }

    const attemptMap = new Map();
    for (const value of safeArray(raw.attempts, MAX_ATTEMPTS)) {
      const attempt = normalizeAttempt(value);
      if (attempt) attemptMap.set(attempt.id, attemptMap.has(attempt.id) ? mergeAttemptRecords(attemptMap.get(attempt.id), attempt) : attempt);
    }
    base.attempts = [...attemptMap.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).slice(-MAX_ATTEMPTS);

    const eventMap = new Map();
    for (const value of safeArray(raw.events, MAX_EVENTS)) {
      if (!value || typeof value !== "object") continue;
      const id = text(value.id, 180);
      const at = iso(value.at);
      if (!id || !at) continue;
      eventMap.set(id, {
        id,
        at,
        type: text(value.type, 80),
        courseId: text(value.courseId, 100),
        itemId: text(value.itemId, 240),
        itemKey: text(value.itemKey, 500),
        sessionId: text(value.sessionId, 180),
        detail: text(value.detail, 1000),
      });
    }
    base.events = [...eventMap.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).slice(-MAX_EVENTS);
    // 启动即修复旧合并/部分备份留下的错误暂稳，不要求先连接本机磁盘。
    for (const key of Object.keys(base.wrongBook)) reconcileWrongEvidence(base, key);
    return base;
  }

  function newer(left, right) {
    const a = iso(left) || "";
    const b = iso(right) || "";
    return b > a;
  }

  function mergeAttemptRecords(previous, attempt) {
    const latest = newer(previous.at, attempt.at) ? attempt : previous;
    return {
      ...latest,
      reviewPointIds: [...new Set([...(previous.reviewPointIds || []), ...(attempt.reviewPointIds || [])])],
    };
  }

  function merge(leftInput, rightInput) {
    const left = normalize(leftInput);
    const right = normalize(rightInput);
    const out = defaults();
    out.updatedAt = newer(left.updatedAt, right.updatedAt) ? right.updatedAt : left.updatedAt;
    out.revision = Math.max(left.revision, right.revision);
    const settings = newer(left.settings.updatedAt, right.settings.updatedAt) ? right.settings : left.settings;
    out.settings = { ...settings };

    for (const key of new Set([...Object.keys(left.reviewCards), ...Object.keys(right.reviewCards)])) {
      if (BLOCKED_KEYS.has(key)) continue;
      const a = left.reviewCards[key];
      const b = right.reviewCards[key];
      out.reviewCards[key] = !a ? b : !b ? a : newer(a.last, b.last) ? b : a;
    }

    const attemptMap = new Map();
    [...left.attempts, ...right.attempts].forEach((attempt) => {
      const previous = attemptMap.get(attempt.id);
      attemptMap.set(attempt.id, previous ? mergeAttemptRecords(previous, attempt) : attempt);
    });
    out.attempts = [...attemptMap.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).slice(-MAX_ATTEMPTS);

    const eventMap = new Map();
    [...left.events, ...right.events].forEach((event) => {
      const previous = eventMap.get(event.id);
      if (!previous || newer(previous.at, event.at)) eventMap.set(event.id, event);
    });
    out.events = [...eventMap.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).slice(-MAX_EVENTS);

    for (const key of new Set([...Object.keys(left.wrongBook), ...Object.keys(right.wrongBook)])) {
      if (BLOCKED_KEYS.has(key)) continue;
      const a = left.wrongBook[key];
      const b = right.wrongBook[key];
      if (!a || !b) {
        out.wrongBook[key] = a || b;
        continue;
      }
      out.wrongBook[key] = combineWrongRecords(a, b);
    }
    // 作答事件是跨端证据的时序基准：只统计最新失败之后的独立再测成功。
    for (const key of Object.keys(out.wrongBook)) reconcileWrongEvidence(out, key);

    for (const field of ["diagnostics", "mockRuns"]) {
      for (const key of new Set([...Object.keys(left[field]), ...Object.keys(right[field])])) {
        if (BLOCKED_KEYS.has(key)) continue;
        const a = left[field][key];
        const b = right[field][key];
        if (!a || !b) out[field][key] = a || b;
        else {
          const aTime = a.completedAt || a.submittedAt || a.startedAt;
          const bTime = b.completedAt || b.submittedAt || b.startedAt;
          const latest = newer(aTime, bTime) ? b : a;
          out[field][key] = {
            ...latest,
            itemIds: [...new Set([...(a.itemIds || []), ...(b.itemIds || [])])],
            itemKeys: [...new Set([...(a.itemKeys || []), ...(b.itemKeys || [])])],
          };
        }
      }
    }
    for (const field of ["tasksDone", "migrations"]) {
      for (const key of new Set([...Object.keys(left[field]), ...Object.keys(right[field])])) {
        if (BLOCKED_KEYS.has(key)) continue;
        const a = left[field][key] || "";
        const b = right[field][key] || "";
        out[field][key] = newer(a, b) ? b : a;
      }
    }
    return normalize(out);
  }

  function touch(progress, at) {
    const stamp = nowIso(at);
    if (!progress.updatedAt || stamp > progress.updatedAt) progress.updatedAt = stamp;
    progress.revision = Math.max(0, finite(progress.revision, 0)) + 1;
    return progress;
  }

  function computeNextSchedule(cardInput, ratingInput, atInput) {
    const rating = Math.max(1, Math.min(4, Math.round(finite(ratingInput, 3))));
    const at = nowIso(atInput);
    const previous = cardInput && normalizeCard({ ...cardInput, last: cardInput.last || at, due: cardInput.due || at });
    const card = previous || {
      due: at,
      last: at,
      stability: 1,
      difficulty: 0.3,
      reps: 0,
      lapses: 0,
      state: "new",
      lastRating: 0,
    };
    let intervalDays;
    let stability = card.stability;
    let difficulty = card.difficulty;
    let lapses = card.lapses;
    if (rating === 1) {
      intervalDays = 1 / 144; // 10 分钟；不是把“一天后”伪装成即时纠错。
      stability = Math.max(0.2, stability * 0.5);
      difficulty = Math.min(1, difficulty + 0.18);
      lapses += 1;
    } else if (rating === 2) {
      intervalDays = card.state === "new" ? 0.5 : Math.max(1, Math.round(stability * 1.2));
      stability = Math.max(0.6, stability * 1.15);
      difficulty = Math.min(1, difficulty + 0.06);
    } else if (rating === 3) {
      intervalDays = card.state === "new" ? 1 : Math.max(1, Math.round(stability * 2.2));
      stability = Math.min(365, Math.max(1, stability * 2.2));
      difficulty = Math.max(0, difficulty - 0.03);
    } else {
      intervalDays = card.state === "new" ? 3 : Math.max(2, Math.round(stability * 3.1));
      stability = Math.min(365, Math.max(2, stability * 3.1));
      difficulty = Math.max(0, difficulty - 0.08);
    }
    intervalDays = Math.min(365, intervalDays);
    return {
      due: new Date(Date.parse(at) + intervalDays * 86400000).toISOString(),
      last: at,
      stability,
      difficulty,
      reps: card.reps + 1,
      lapses,
      state: rating === 1 ? "relearning" : "review",
      lastRating: rating,
    };
  }

  function localDate(atInput) {
    const date = new Date(nowIso(atInput));
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function failedQuestionAttempt(attempt) {
    return attempt.itemType === "question" && ["incorrect", "partial", "uncertain"].includes(attempt.result);
  }

  function successfulRetestAttempt(attempt) {
    return attempt.itemType === "question" && attempt.result === "correct" && (attempt.mode === "retest" || attempt.retestOf);
  }

  function reconcileWrongEvidence(progress, key) {
    const wrong = progress.wrongBook[key];
    if (!wrong) return null;
    const relevant = progress.attempts
      .filter((attempt) => attempt.itemKey === key && (failedQuestionAttempt(attempt) || successfulRetestAttempt(attempt)))
      .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    if (!relevant.length) return wrong;
    const failures = relevant.filter(failedQuestionAttempt);
    const latestFailure = failures[failures.length - 1] || null;
    // lastFailedAt 独立于 lastResult 持久保存；后续成功、归一和合并都不能擦除失败边界。
    const failureAt = [latestFailure?.at || "", wrong.lastFailedAt || "", wrong.addedAt || ""]
      .filter(Boolean).sort().at(-1) || "";
    const successes = relevant.filter((attempt) => successfulRetestAttempt(attempt) && (!failureAt || attempt.at > failureAt));
    const firstSuccessByDate = new Map();
    for (const attempt of successes) {
      const date = localDate(attempt.at);
      if (!firstSuccessByDate.has(date)) firstSuccessByDate.set(date, attempt);
    }
    const successDates = [...firstSuccessByDate.keys()].sort();
    const secondDate = successDates[1] || "";
    const latestEvidence = [...(latestFailure ? [latestFailure] : []), ...successes].sort((a, b) => a.at.localeCompare(b.at)).at(-1) || null;
    const lastResult = wrong.updatedAt && (!latestEvidence || wrong.updatedAt > latestEvidence.at) ? wrong.lastResult : latestEvidence ? latestEvidence.result : wrong.lastResult;
    progress.wrongBook[key] = {
      ...wrong,
      updatedAt: latestEvidence && newer(wrong.updatedAt, latestEvidence.at) ? latestEvidence.at : wrong.updatedAt,
      lastFailedAt: failureAt,
      lastSeenAt: newer(wrong.lastSeenAt, relevant[relevant.length - 1].at) ? relevant[relevant.length - 1].at : wrong.lastSeenAt,
      reviewPointIds: [...new Set([...(wrong.reviewPointIds || []), ...relevant.flatMap((attempt) => attempt.reviewPointIds || [])])],
      successDates,
      open: successDates.length < 2,
      resolvedAt: secondDate ? firstSuccessByDate.get(secondDate).at : "",
      lastResult,
    };
    return progress.wrongBook[key];
  }

  function appendEvent(progress, event) {
    const id = text(event.id, 180);
    if (!id || progress.events.some((item) => item.id === id)) return;
    progress.events.push({
      id,
      at: nowIso(event.at),
      type: text(event.type, 80),
      courseId: text(event.courseId, 100),
      itemId: text(event.itemId, 240),
      itemKey: text(event.itemKey, 500),
      sessionId: text(event.sessionId, 180),
      detail: text(event.detail, 1000),
    });
    progress.events = progress.events.slice(-MAX_EVENTS);
  }

  function recordAttempt(input, rawAttempt) {
    const progress = normalize(input);
    const attempt = normalizeAttempt(rawAttempt);
    if (!attempt) throw new Error("学习事件缺少有效的 id、courseId 或 itemId");
    if (progress.attempts.some((item) => item.id === attempt.id)) return progress;
    progress.attempts.push(attempt);
    progress.attempts = progress.attempts.slice(-MAX_ATTEMPTS);
    appendEvent(progress, {
      id: `event:${attempt.id}`,
      at: attempt.at,
      type: "attempt",
      courseId: attempt.courseId,
      itemId: attempt.itemId,
      itemKey: attempt.itemKey,
      sessionId: attempt.sessionId,
      detail: `${attempt.mode}/${attempt.result}/${attempt.verification}`,
    });

    if (attempt.itemType === "review_point" && attempt.rating >= 1 && attempt.rating <= 4) {
      progress.reviewCards[attempt.itemKey] = computeNextSchedule(progress.reviewCards[attempt.itemKey], attempt.rating, attempt.at);
    }

    if (attempt.itemType === "question") {
      // 仅保存主观题草稿不等于答错；没有判分或自评就不进入错题本。
      const failed = ["incorrect", "partial", "uncertain"].includes(attempt.result);
      const key = attempt.itemKey;
      let wrong = progress.wrongBook[key];
      if (failed) {
        wrong = wrong || normalizeWrong({
          addedAt: attempt.at,
          updatedAt: attempt.at,
          open: true,
          misses: 0,
          courseId: attempt.courseId,
          itemId: attempt.itemId,
          reviewPointIds: attempt.reviewPointIds,
          successDates: [],
        });
        progress.wrongBook[key] = {
          ...wrong,
          updatedAt: attempt.at,
          lastFailedAt: [wrong.lastFailedAt, attempt.at].filter(Boolean).sort().at(-1),
          lastSeenAt: attempt.at,
          resolvedAt: "",
          open: true,
          misses: wrong.misses + 1,
          courseId: attempt.courseId,
          itemId: attempt.itemId,
          itemType: attempt.itemType,
          mode: text(rawAttempt.setMode || attempt.mode, 60),
          chapterId: text(rawAttempt.chapterId, 100),
          reviewPointIds: [...new Set([...(wrong.reviewPointIds || []), ...attempt.reviewPointIds])],
          answerStatus: attempt.answerStatus,
          sourceKind: attempt.sourceKind,
          successDates: [],
          lastResult: attempt.result,
        };
        reconcileWrongEvidence(progress, key);
      } else if (wrong && wrong.open && successfulRetestAttempt(attempt)) {
        // 旧记录可能乱序导入；只让最新失败之后的成功进入稳定证据。
        reconcileWrongEvidence(progress, key);
      }
    }
    return touch(progress, attempt.at);
  }

  function collectRepairPointIds(progress, courseId) {
    const ids = [];
    const seen = new Set();
    const wrong = Object.values(progress.wrongBook)
      .filter((item) => item.open && item.courseId === courseId && item.itemType === "question")
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    for (const item of wrong) {
      for (const pointId of item.reviewPointIds || []) {
        if (!seen.has(pointId)) { seen.add(pointId); ids.push(pointId); }
      }
    }
    return ids;
  }

  function repairPointIds(progressInput, courseId) {
    return collectRepairPointIds(normalize(progressInput), text(courseId, 100));
  }

  function buildReviewQueue(pointsInput, cardsInput, options = {}) {
    const points = Array.isArray(pointsInput) ? pointsInput.filter((point) => point && point.id) : [];
    const cards = dict(cardsInput);
    const courseId = text(options.courseId);
    const now = nowIso(options.now);
    const mode = text(options.mode || "due", 30);
    const newLimit = Math.max(0, Math.round(finite(options.newLimit, 12)));
    const sessionLimit = Math.max(1, Math.min(100, Math.round(finite(options.sessionLimit, 12))));
    const repairIds = mode === "repair"
      ? (Array.isArray(options.repairPointIds) ? [...new Set(options.repairPointIds.map((x) => text(x, 240)).filter(Boolean))] : collectRepairPointIds(normalize(options.progress), courseId))
      : [];
    const repairRank = new Map(repairIds.map((pointId, index) => [pointId, index]));
    const key = (point) => `review:${courseId}/${point.id}`;
    const due = [];
    const weak = [];
    const fresh = [];
    const repair = [];
    const all = [];
    for (const point of points) {
      const card = cards[key(point)];
      const entry = { point, card: card || null, key: key(point) };
      all.push(entry);
      if (repairRank.has(point.id)) repair.push(entry);
      if (!card) fresh.push(entry);
      else {
        if (card.due <= now) due.push(entry);
        if (card.lastRating <= 2 || card.lapses > 0 || card.difficulty >= 0.55) weak.push(entry);
      }
    }
    const oldestFirst = (a, b) => a.card.due.localeCompare(b.card.due) || a.card.last.localeCompare(b.card.last);
    due.sort(oldestFirst);
    weak.sort((a, b) => (a.card.lastRating - b.card.lastRating) || oldestFirst(a, b));
    repair.sort((a, b) => repairRank.get(a.point.id) - repairRank.get(b.point.id));
    let queue;
    if (mode === "repair") queue = repair;
    else if (mode === "new") queue = fresh.slice(0, newLimit || points.length);
    else if (mode === "weak") queue = weak;
    else if (mode === "all") queue = all;
    else if (mode === "smart") {
      // 一轮是短工作块而非每日配额：先救到期红黄，再覆盖新点，最后才轮到到期绿灯。
      const red = due.filter((entry) => entry.card.lastRating === 1);
      const yellow = due.filter((entry) => entry.card.lastRating !== 1 && entry.card.lastRating <= 2);
      const green = due.filter((entry) => entry.card.lastRating >= 3);
      queue = [...red, ...yellow, ...fresh, ...green].slice(0, sessionLimit);
    } else queue = [...due, ...fresh.slice(0, newLimit)];
    const selected = new Set();
    return queue.filter((entry) => {
      if (selected.has(entry.key)) return false;
      selected.add(entry.key); return true;
    });
  }

  function diagnosticCandidates(questionGroups) {
    const candidates = [];
    for (const group of Array.isArray(questionGroups) ? questionGroups : []) {
      for (const question of Array.isArray(group?.questions) ? group.questions : []) {
        if (!question?.id || question.kind === "poll") continue;
        const answerStatus = text(question.answer_status || question.source_evidence?.answer_status, 120);
        if (["no_fixed_answer", "textbook_question_no_published_answer"].includes(answerStatus)) continue;
        const objective = ["single", "multi", "judge", "blank"].includes(question.kind)
          && Array.isArray(question.answer_keys) && question.answer_keys.length > 0;
        candidates.push({
          question,
          setMode: text(group.setMode, 60),
          setKind: text(group.setKind || question.source_kind, 100),
          chapterId: text(group.chapterId || question.chapter_id, 100),
          chapterTitle: text(group.chapterTitle || question.chapter, 300),
          objective,
          answerStatus,
        });
      }
    }
    return candidates;
  }

  function stableNumber(value) {
    let hash = 2166136261;
    for (const char of text(value)) {
      hash ^= char.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function selectDiagnostic(questionGroups, options = {}) {
    const limit = Math.max(1, Math.min(30, Math.round(finite(options.limit, 6))));
    let candidates = diagnosticCandidates(questionGroups);
    const seen = new Set();
    candidates = candidates.filter((entry) => {
      const id = text(entry.question.id);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    candidates.sort((a, b) => {
      const sourceA = a.setKind === "teacher_source" || a.question.source_kind === "teacher_source" ? 0 : a.setKind === "textbook" ? 1 : 2;
      const sourceB = b.setKind === "teacher_source" || b.question.source_kind === "teacher_source" ? 0 : b.setKind === "textbook" ? 1 : 2;
      return sourceA - sourceB || stableNumber(a.question.id) - stableNumber(b.question.id);
    });
    const chapterMap = new Map();
    for (const entry of candidates) {
      const key = entry.chapterId || entry.chapterTitle || "other";
      if (!chapterMap.has(key)) chapterMap.set(key, []);
      chapterMap.get(key).push(entry);
    }
    const chapters = [...chapterMap.values()];
    const selected = [];
    // 先跨章抽样，避免“诊断”只测第一章。客观题最多约占一半，保留真实输出样本。
    const objectiveCap = Math.max(1, Math.floor(limit / 2));
    let objectiveCount = 0;
    for (let round = 0; selected.length < limit && round < 100; round += 1) {
      for (const chapter of chapters) {
        if (selected.length >= limit) break;
        const index = chapter.findIndex((entry) => !entry._selected && (!entry.objective || objectiveCount < objectiveCap));
        if (index < 0) continue;
        const entry = chapter[index];
        entry._selected = true;
        if (entry.objective) objectiveCount += 1;
        selected.push(entry);
      }
    }
    if (selected.length < limit) {
      for (const entry of candidates) {
        if (selected.length >= limit) break;
        if (!entry._selected) {
          entry._selected = true;
          selected.push(entry);
        }
      }
    }
    candidates.forEach((entry) => { delete entry._selected; });
    return selected.map((entry) => ({
      ...entry,
      itemKey: `${text(options.courseId)}/${entry.setMode}/${entry.chapterId}/${entry.question.id}`,
    }));
  }

  function completedDiagnostic(progressInput, courseId) {
    const progress = normalize(progressInput);
    return Object.values(progress.diagnostics)
      .filter((session) => session.courseId === courseId && session.completedAt)
      .sort((a, b) => b.completedAt.localeCompare(a.completedAt))[0] || null;
  }

  function importLegacy(input, rawLegacy) {
    let progress = normalize(input);
    const initialCounts = [progress.attempts.length, progress.events.length, Object.keys(progress.reviewCards).length, Object.keys(progress.wrongBook).length];
    const legacy = rawLegacy && typeof rawLegacy === "object" && !Array.isArray(rawLegacy) ? rawLegacy : {};
    const courseOf = id => text(id).split(/[\/:]/)[0];
    const resultOf = value => value === true ? "correct" : value === false ? "incorrect" : "ungraded";
    const attemptHistory = dict(legacy.attempt_history);
    for (const [legacyId, value] of Object.entries(attemptHistory)) {
      const at = iso(value.at) || (Number(legacy.updatedAt) ? new Date(Number(legacy.updatedAt)).toISOString() : "");
      const correct = value.correct === true ? true : value.correct === false ? false : null;
      progress = recordAttempt(progress, {
        id: `legacy-attempt:${stableNumber(`${legacyId}|${at}|${value.correct}`)}`,
        courseId: courseOf(legacyId), itemType: "question", itemId: `legacy-question:${legacyId}`,
        sourceKind: "legacy", answerStatus: "legacy_unverified", mode: "selftest",
        result: resultOf(value.correct), verification: correct === null ? "none" : "self_reported",
        rating: correct === true ? 3 : correct === false ? 1 : 0, at
      });
    }
    const cards = dict(legacy.review_cards);
    for (const [legacyId, value] of Object.entries(cards)) {
      const key = `legacy-review:${text(legacyId, 400)}`;
      const last = iso(value.last_review || value.last || value.due);
      const due = iso(value.due || value.last_review || value.last);
      if (progress.reviewCards[key] || !last || !due) continue;
      progress.reviewCards[key] = normalizeCard({
        due, last, stability: value.stability, difficulty: value.difficulty,
        reps: value.reps, lapses: value.lapses, state: "legacy_imported", lastRating: value.last_rating
      });
    }
    const wrongBook = dict(legacy.wrong_book);
    for (const [legacyId, value] of Object.entries(wrongBook)) {
      progress = recordAttempt(progress, {
        id: `legacy-wrong:${stableNumber(legacyId)}`, courseId: courseOf(legacyId), itemType: "question",
        itemId: `legacy-question:${legacyId}`, sourceKind: "legacy", answerStatus: "legacy_unverified",
        mode: "selftest", result: "incorrect", verification: "self_reported", rating: 1,
        at: iso(value.lastWrong || value.last_wrong || value.addedAt || value.updatedAt)
      });
    }
    const wrongReviews = dict(legacy.wrong_reviews);
    for (const [legacyId, values] of Object.entries(wrongReviews)) {
      if (!Array.isArray(values)) continue;
      values.forEach((value, index) => {
        const at = iso(typeof value === "string" ? value : value.at || value.date);
        progress = recordAttempt(progress, {
          id: `legacy-retest:${stableNumber(`${legacyId}|${at}|${index}`)}`, courseId: courseOf(legacyId), itemType: "question",
          itemId: `legacy-question:${legacyId}`, sourceKind: "legacy", answerStatus: "legacy_unverified",
          mode: "retest", result: "correct", verification: "self_reported", rating: 3,
          retestOf: `legacy-question:${legacyId}`, at
        });
      });
    }
    const diagnostics = dict(legacy.diagnostic_results);
    for (const [diagnosticId, value] of Object.entries(diagnostics)) {
      for (const item of Array.isArray(value.items) ? value.items : []) {
        const itemId = text(item.card_id || item.question_id || item.id, 240);
        if (!itemId) continue;
        const quality = Number(item.quality);
        const isQuestion = item.kind === "question";
        const rating = !Number.isFinite(quality) ? 0 : quality <= 2 ? 1 : quality === 3 ? 2 : quality === 4 ? 3 : 4;
        progress = recordAttempt(progress, {
          id: `legacy-diagnostic:${stableNumber(`${diagnosticId}|${itemId}`)}`,
          courseId: text(value.course_id || courseOf(itemId), 100), itemType: isQuestion ? "question" : "review_point",
          itemId: `legacy-${isQuestion ? "question" : "point"}:${itemId}`,
          sourceKind: "legacy", answerStatus: "legacy_unverified", mode: "diagnostic",
          result: !Number.isFinite(quality) ? "ungraded" : quality >= 3 ? "correct" : "incorrect",
          verification: Number.isFinite(quality) ? "self_reported" : "none", rating,
          at: iso(value.completed_at || value.completedAt || item.at)
        });
      }
    }
    const completed = dict(legacy.completed_daily);
    for (const [date, ids] of Object.entries(completed)) {
      for (const taskId of Array.isArray(ids) ? ids : []) {
        appendEvent(progress, {
          id: `legacy-plan:${stableNumber(`${date}|${taskId}`)}`, type: "legacy_plan_completion",
          courseId: courseOf(taskId), itemId: text(taskId, 240), at: `${date}T12:00:00.000Z`,
          detail: "旧计划完成记录不是掌握证据"
        });
      }
    }
    const finalCounts = [progress.attempts.length, progress.events.length, Object.keys(progress.reviewCards).length, Object.keys(progress.wrongBook).length];
    const changed = finalCounts.some((count, index) => count !== initialCounts[index]);
    if (changed || !progress.migrations.legacy) {
      progress.migrations.legacy ||= nowIso();
      return touch(progress);
    }
    return progress;
  }

  function mergePublicV1(leftInput, rightInput) {
    const a = leftInput && typeof leftInput === "object" && !Array.isArray(leftInput) ? leftInput : {};
    const b = rightInput && typeof rightInput === "object" && !Array.isArray(rightInput) ? rightInput : {};
    const stamp = value => {
      const numeric = Number(value);
      if (Number.isFinite(numeric) && numeric > 0) return numeric;
      const parsed = Date.parse(text(value, 80));
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const newerStamp = (left, right) => stamp(left) >= stamp(right) ? left : right;
    const plain = value => value && typeof value === "object" && !Array.isArray(value);
    const deepMerge = (older, newer) => {
      if (plain(older) && plain(newer)) {
        const out = Object.create(null);
        for (const key of new Set([...Object.keys(older), ...Object.keys(newer)])) {
          if (BLOCKED_KEYS.has(key)) continue;
          out[key] = deepMerge(older[key], newer[key]);
        }
        return out;
      }
      return newer === undefined ? older : newer;
    };
    const favorB = stamp(b.updatedAt) > stamp(a.updatedAt);
    const newer = favorB ? b : a, older = favorB ? a : b;
    const pa = dict(a.progress), pb = dict(b.progress);
    const sa = dict(pa.selftest), sb = dict(pb.selftest);
    const checksA = dict(sa.checks), checksB = dict(sb.checks);
    const savedA = dict(sa.saved), savedB = dict(sb.saved);
    const answerTimesA = dict(sa.answerTimes), answerTimesB = dict(sb.answerTimes);
    const draftTimesA = dict(sa.draftTimes), draftTimesB = dict(sb.draftTimes);
    for (const [key, check] of Object.entries(checksA)) if (!answerTimesA[key] && plain(check)) answerTimesA[key] = check.checkedAt || check.at || "";
    for (const [key, check] of Object.entries(checksB)) if (!answerTimesB[key] && plain(check)) answerTimesB[key] = check.checkedAt || check.at || "";
    for (const [key, value] of Object.entries(savedA)) if (!draftTimesA[key]) draftTimesA[key] = value;
    for (const [key, value] of Object.entries(savedB)) if (!draftTimesB[key]) draftTimesB[key] = value;
    const empty = value => value === undefined || value === null || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && !value.length);
    const mergeTimes = (left, right) => {
      const out = Object.create(null);
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
        if (BLOCKED_KEYS.has(key)) continue;
        const value = newerStamp(left[key], right[key]);
        if (value !== undefined && value !== null && value !== "") out[key] = value;
      }
      return out;
    };
    const mergeValues = (left, right, leftTimes, rightTimes) => {
      const out = Object.create(null);
      for (const key of new Set([...Object.keys(left), ...Object.keys(right), ...Object.keys(leftTimes), ...Object.keys(rightTimes)])) {
        if (BLOCKED_KEYS.has(key)) continue;
        const at = stamp(leftTimes[key]), bt = stamp(rightTimes[key]);
        let takeB = bt > at || (bt === at && favorB);
        let value = takeB ? right[key] : left[key], other = takeB ? left[key] : right[key];
        if (value === undefined) { value = other; other = takeB ? right[key] : left[key]; }
        // 离线端的空字符串/空数组不能抹掉另一端已经写下的答案。
        if (empty(value) && !empty(other)) value = other;
        if (value !== undefined) out[key] = value;
      }
      return out;
    };
    const answerTimes = mergeTimes(answerTimesA, answerTimesB);
    const draftTimes = mergeTimes(draftTimesA, draftTimesB);
    const answers = mergeValues(dict(sa.answers), dict(sb.answers), answerTimesA, answerTimesB);
    const drafts = mergeValues(dict(sa.drafts), dict(sb.drafts), draftTimesA, draftTimesB);
    const checks = Object.create(null);
    for (const key of new Set([...Object.keys(checksA), ...Object.keys(checksB)])) {
      if (BLOCKED_KEYS.has(key)) continue;
      const left = checksA[key], right = checksB[key];
      const at = stamp(plain(left) ? left.checkedAt || left.at : ""), bt = stamp(plain(right) ? right.checkedAt || right.at : "");
      const selected = bt > at || (bt === at && favorB) ? right : left;
      const edited = Math.max(stamp(answerTimes[key]), stamp(draftTimes[key]));
      const checked = Math.max(at, bt);
      // 新编辑使旧判分失效，不能因“并集合并”把已删除的旧对号复活。
      if (plain(selected) && (!edited || (checked && checked >= edited))) checks[key] = selected;
    }
    const saved = Object.create(null);
    for (const key of new Set([...Object.keys(savedA), ...Object.keys(savedB)])) {
      if (BLOCKED_KEYS.has(key)) continue;
      const value = newerStamp(savedA[key], savedB[key]);
      const edited = Math.max(stamp(answerTimes[key]), stamp(draftTimes[key]));
      if (value !== undefined && value !== "" && (!edited || stamp(value) >= edited)) saved[key] = value;
    }
    const timedField = field => {
      const left = dict(pa[field]), right = dict(pb[field]), out = Object.create(null);
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
        if (!BLOCKED_KEYS.has(key)) out[key] = newerStamp(left[key], right[key]);
      }
      return out;
    };
    const progress = {
      version: 1,
      updatedAt: text(newerStamp(pa.updatedAt, pb.updatedAt), 80),
      lastHash: text(dict(newer.progress).lastHash, 4000),
      positions: deepMerge(dict(older.progress).positions, dict(newer.progress).positions),
      reviewSeen: timedField("reviewSeen"),
      recalled: timedField("recalled"),
      selftest: { answers, drafts, checks, saved, answerTimes, draftTimes },
    };
    return {
      schemaVersion: 1,
      courseId: text(newer.courseId || older.courseId || "ai_env_innovation", 100),
      chapterByCourse: deepMerge(dict(older.chapterByCourse), dict(newer.chapterByCourse)),
      progress,
      updatedAt: text(newerStamp(a.updatedAt, b.updatedAt), 80),
    };
  }

  function importPublicV1(input, rawPublic) {
    let progress = normalize(input);
    let changed = false;
    const eventTime = (value) => {
      const numeric = Number(value);
      if (Number.isFinite(numeric) && numeric > 0) {
        const date = new Date(numeric);
        if (Number.isFinite(date.getTime())) return date.toISOString();
      }
      return iso(value);
    };
    const publicState = rawPublic && typeof rawPublic === "object" && !Array.isArray(rawPublic) ? rawPublic : {};
    const old = dict(publicState.progress);
    const selftest = dict(old.selftest);
    const checks = dict(selftest.checks), saved = dict(selftest.saved), recalled = dict(old.recalled);
    const parseKey = key => {
      const parts = text(key, 500).split("/");
      return { courseId: parts[0] || "", setMode: parts[1] || "", chapterId: parts[2] || "", itemId: parts.slice(3).join("/") };
    };
    for (const [key, value] of Object.entries(checks)) {
      const parsed = parseKey(key); if (!parsed.courseId || !parsed.itemId) continue;
      const correct = value.correct === true ? true : value.correct === false ? false : null;
      const at = eventTime(value.checkedAt || value.at);
      const fingerprint = stableNumber(JSON.stringify([key, correct, at]));
      const before = progress.attempts.length;
      progress = recordAttempt(progress, {
        id: `public-check:${fingerprint}`, courseId: parsed.courseId, itemType: "question", itemId: parsed.itemId, itemKey: key,
        sourceKind: "unknown", answerStatus: "unknown", mode: "selftest", setMode: parsed.setMode, chapterId: parsed.chapterId,
        result: resultLabel(correct), verification: correct === null ? "none" : "answer_key",
        rating: correct === true ? 3 : correct === false ? 1 : 0, at
      });
      changed ||= progress.attempts.length !== before;
    }
    for (const [key, at] of Object.entries(saved)) {
      if (checks[key]) continue;
      const parsed = parseKey(key); if (!parsed.courseId || !parsed.itemId) continue;
      const eventAt = eventTime(at);
      const before = progress.attempts.length;
      progress = recordAttempt(progress, {
        id: `public-save:${stableNumber(JSON.stringify([key, eventAt]))}`, courseId: parsed.courseId, itemType: "question", itemId: parsed.itemId, itemKey: key,
        sourceKind: "unknown", answerStatus: "unknown", mode: "selftest", setMode: parsed.setMode, chapterId: parsed.chapterId,
        result: "ungraded", verification: "none", rating: 0, at: eventAt, note: "仅迁移已保存作答；没有判分，不记为错误或掌握"
      });
      changed ||= progress.attempts.length !== before;
    }
    for (const [key, at] of Object.entries(recalled)) {
      const parts = text(key, 500).split("/"); const itemId = parts.pop(); const courseId = parts[0] || "";
      if (!courseId || !itemId) continue;
      const eventAt = eventTime(at);
      const before = progress.events.length;
      appendEvent(progress, {
        id: `public-recall:${stableNumber(JSON.stringify([key, eventAt]))}`, type: "recall_started", courseId, itemId,
        itemKey: `review:${courseId}/${itemId}`, at: eventAt, detail: "公网旧版只记录开始自忆，未记录评分，不能推断掌握"
      });
      changed ||= progress.events.length !== before;
    }
    if (changed || !progress.migrations.publicV1) {
      progress.migrations.publicV1 ||= nowIso();
      return touch(progress);
    }
    return progress;
  }

  function resultLabel(correct) {
    return correct === true ? "correct" : correct === false ? "incorrect" : "ungraded";
  }

  function buildDailyTasks(input) {
    const progress = normalize(input.progress);
    const now = nowIso(input.now);
    const exams = dict(input.examDates);
    const labels = dict(input.courseLabels);
    const summaries = dict(input.learnSummaries);
    const courseIds = Array.isArray(input.courseIds) ? input.courseIds : Object.keys(labels);
    const budget = Math.max(20, Math.min(1440, Math.round(finite(input.dailyMinutes, progress.settings.dailyMinutes))));
    const candidates = [];
    for (const courseId of courseIds) {
      const examAt = iso(exams[courseId]);
      const days = examAt ? Math.max(0, Math.ceil((Date.parse(examAt) - Date.parse(now)) / 86400000)) : 30;
      if (examAt && Date.parse(examAt) + 4 * 3600000 < Date.parse(now)) continue;
      const urgency = Math.max(0, 14 - Math.min(14, days));
      const label = text(labels[courseId] || courseId, 100);
      const wrong = Object.values(progress.wrongBook).filter((item) => item.open && item.courseId === courseId).length;
      const repairIds = collectRepairPointIds(progress, courseId);
      const due = Object.entries(progress.reviewCards).filter(([key, card]) => key.startsWith(`review:${courseId}/`) && card.due <= now).length;
      const diagnostic = completedDiagnostic(progress, courseId);
      const totalPoints = finite(summaries[courseId]?.review_points, 0);
      const attempted = new Set(progress.attempts.filter((item) => item.courseId === courseId).map((item) => item.itemKey)).size;
      if (!diagnostic) {
        candidates.push({
          id: `diagnostic:${courseId}`,
          courseId,
          kind: "diagnostic",
          title: `${label} · 冷启动诊断（6题跨章抽样）`,
          minutes: 25,
          score: 180 + urgency * 8,
          route: `#diagnostic/${encodeURIComponent(courseId)}`,
          why: "尚无本科诊断完成记录；先建立基线，不能把空记录解释为已学或零掌握。",
        });
      }
      if (repairIds.length) {
        candidates.push({
          id: `repair:${courseId}`,
          courseId,
          kind: "repair",
          title: `${label} · 失败补漏（${repairIds.length} 个关联复习点）`,
          minutes: Math.min(40, 6 + repairIds.length * 3),
          // 已有失败证据先于任何课程的新诊断；考期只在同一证据层内调整顺序。
          score: 400 + urgency * 8 + Math.min(30, repairIds.length * 2),
          route: `#review/${encodeURIComponent(courseId)}/queue/repair`,
          why: "这些复习点来自已答错题目的既有映射；先补缺失能力，再回原错题独立再测。补漏本身不会清掉错题。",
        });
      }
      if (wrong) {
        candidates.push({
          id: `retest:${courseId}`,
          courseId,
          kind: "retest",
          title: `${label} · 错题再测（${wrong} 项待稳）`,
          minutes: Math.min(45, 8 + wrong * 3),
          // 无映射错题也必须先于新诊断；本层最高分仍低于任一补漏任务。
          score: 320 + urgency * 2 + Math.min(20, wrong),
          route: `#wrongbook/${encodeURIComponent(courseId)}`,
          why: "优先处理已有错误证据；需不同日期两次再测成功才暂稳。",
        });
      }
      if (due) {
        candidates.push({
          id: `due:${courseId}`,
          courseId,
          kind: "review",
          title: `${label} · 到期回忆（${due} 点）`,
          minutes: Math.min(50, 5 + due * 2),
          score: 145 + urgency * 7 + Math.min(30, due),
          route: `#review/${encodeURIComponent(courseId)}/queue/due`,
          why: "这些点已有明确到期时间；先不看答案自忆，再评分调度。",
        });
      }
      // 正向学习不被诊断串行锁死：诊断用于校准优先级，不是开始学习的前置门票。
      if (totalPoints) {
        candidates.push({
          id: `new:${courseId}`,
          courseId,
          kind: "learn",
          title: `${label} · 新复习点主动回忆`,
          minutes: 35,
          score: 105 + urgency * 6,
          route: `#review/${encodeURIComponent(courseId)}/queue/new`,
          why: `本科共 ${totalPoints} 点，但数量不是掌握率。每轮只取一个短工作块；是否诊断只影响优先级，不阻塞主动回忆。`,
        });
        candidates.push({
          id: `transfer:${courseId}`,
          courseId,
          kind: "transfer",
          title: `${label} · 变式/章节自测`,
          minutes: 35,
          score: 100 + urgency * 6 + (attempted ? 4 : 0),
          route: `#practice/${encodeURIComponent(courseId)}/self`,
          why: "回忆之后换题作答，检查能否迁移；主观自评分与客观判分分开。",
        });
        if (attempted >= 4) {
          candidates.push({
            id: `mock:${courseId}`,
            courseId,
            kind: "mock",
            title: `${label} · 限时综合训练`,
            minutes: 60,
            score: 75 + urgency * 6,
            route: `#mock/${encodeURIComponent(courseId)}`,
            why: "已有至少4个不同项目的作答事件才建议整卷；计时与分值均为训练设置，非官方考制。",
          });
        }
      }
    }
    candidates.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    const selected = [];
    let used = 0;
    for (const task of candidates) {
      if (progress.tasksDone[`${localDate(now)}:${task.id}`]) continue;
      if (selected.length && used + task.minutes > budget) continue;
      if (used + task.minutes > budget && selected.length) continue;
      selected.push(task);
      used += task.minutes;
      if (used >= budget) break;
    }
    return { tasks: selected.slice(0, 8), candidates, usedMinutes: used, budget, overflow: used > budget };
  }

  function diagnosticSummary(progressInput, sessionId) {
    const progress = normalize(progressInput);
    const attempts = progress.attempts.filter((item) => item.sessionId === sessionId);
    const auto = attempts.filter((item) => item.verification === "answer_key");
    const self = attempts.filter((item) => item.verification === "self_reported");
    return {
      attempts: attempts.length,
      autoGraded: auto.length,
      autoCorrect: auto.filter((item) => item.result === "correct").length,
      selfRated: self.length,
      selfCorrect: self.filter((item) => item.result === "correct").length,
      ungraded: attempts.filter((item) => item.verification === "none" || item.result === "ungraded").length,
      note: "仅是小样本作答证据，不是全科掌握率，也不预测正式考试分数。",
    };
  }

  return {
    VERSION,
    defaults,
    normalize,
    merge,
    touch,
    recordAttempt,
    appendEvent,
    computeNextSchedule,
    repairPointIds,
    buildReviewQueue,
    diagnosticCandidates,
    selectDiagnostic,
    completedDiagnostic,
    importLegacy,
    mergePublicV1,
    importPublicV1,
    buildDailyTasks,
    diagnosticSummary,
    localDate,
    iso,
    text,
    dict,
  };
});
