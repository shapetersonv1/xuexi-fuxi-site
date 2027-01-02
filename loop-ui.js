/* 今日诊断、动态任务、到期复习、错题再测与限时训练的界面控制层。 */
(function (global) {
  "use strict";
  const SESSION_KEY = "daoshengyi_learning_session_v1";
  let ctx = null, config = null, session = null, reviewSession = null, ticker = 0;
  const shortNames = { ai_env_innovation: "AI", maogai_2023: "毛概", eia: "环评", water_pollution: "水污染" };
  const statusNames = {
    ocr_unverified: "OCR 待人工校订", calculated_reference: "校订参考", teacher_calibrated: "教师话语校订",
    textbook_question_no_published_answer: "教材未公布答案", no_fixed_answer: "无固定答案", legacy_unverified: "旧版记录，答案状态未核实"
  };
  function esc(value) { return ctx.escapeHtml(value == null ? "" : String(value)); }
  function txt(value) { return value == null ? "" : String(value); }
  function courseName(id) { return shortNames[id] || ctx.manifestCourse(id)?.course?.short_name || ctx.manifestCourse(id)?.course?.name || id; }
  function store() { return ctx.state().loopStore; }
  function id(prefix) { return `${prefix}:${global.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}:${Math.random()}`}`; }
  function saveSession() { try { localStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch (_) {} }
  function loadSession() { try { session = JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch (_) { session = null; } }
  function nav(hash) { if (location.hash === hash) ctx.refresh(); else location.hash = hash; }
  function sourceLabel(entry) {
    const q = entry.question || entry;
    const kind = q.source_kind || entry.setKind || "training";
    return kind === "teacher_source" ? "教师来源材料" : kind === "textbook" ? "教材题目" : "训练整理材料";
  }
  function answerStatus(q) { return q.answer_status || q.source_evidence?.answer_status || "unknown"; }
  function answerStatusLabel(q) { return statusNames[answerStatus(q)] || `答案状态：${answerStatus(q)}`; }
  function plain(markdown) { return esc(markdown || "本题未提供已核实参考答案。请回原资料核对，不把生成内容当作教师答案。").replace(/\n/g, "<br>"); }
  function normalizeAnswer(value) { return txt(value).trim().replace(/\s+/g, "").toUpperCase(); }
  function selectedValue(entry, answer) {
    const q = entry.question;
    if (["single", "judge"].includes(q.kind)) return txt(answer || "");
    if (q.kind === "multi") return Array.isArray(answer) ? answer.slice().sort() : [];
    return txt(answer || "");
  }
  function gradeObjective(entry, answer) {
    const q = entry.question;
    if (["textbook_question_no_published_answer", "no_fixed_answer"].includes(answerStatus(q))) return null;
    if (q.kind === "blank") {
      const result = ctx.gradeBlank(q, txt(answer || ""));
      return result && typeof result.correct === "boolean" ? result.correct : null;
    }
    if (!Array.isArray(q.answer_keys) || !q.answer_keys.length) return null;
    const actual = selectedValue(entry, answer), expected = q.answer_keys.slice().sort();
    if (q.kind === "multi") return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
    return normalizeAnswer(actual) === normalizeAnswer(expected[0]);
  }
  function hasAnswer(value) { return Array.isArray(value) ? value.length > 0 : txt(value).trim().length > 0; }
  function resultForRating(rating) { return rating <= 1 ? "incorrect" : rating === 2 ? "partial" : "correct"; }
  function wrongbookRoute(courseId) {
    return `#practice/${encodeURIComponent(courseId || ctx.coreIds()[0] || "")}/wrongbook`;
  }
  function routeForTask(task) {
    if (task.kind === "diagnostic") return `#session/diagnostic/${encodeURIComponent(task.courseId)}`;
    if (task.kind === "retest") return wrongbookRoute(task.courseId);
    if (task.kind === "mock") return `#session/mock/${encodeURIComponent(task.courseId)}`;
    return task.route;
  }
  function taskIcon(kind) { return { diagnostic: "诊", repair: "补", review: "忆", learn: "学", retest: "错", transfer: "测", mock: "卷" }[kind] || "学"; }

  function init(context, learningConfig) {
    ctx = context; config = learningConfig || {}; loadSession();
    document.addEventListener("click", handleClick);
    document.addEventListener("input", handleInput);
    document.addEventListener("change", handleChange);
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && session && ctx.state().route.view === "session") nav(sessionReturnHash());
    });
  }
  function labels() {
    const result = {};
    for (const courseId of ctx.coreIds()) result[courseId] = courseName(courseId);
    return result;
  }
  function summaries() {
    const result = {};
    for (const courseId of ctx.coreIds()) result[courseId] = ctx.manifestCourse(courseId)?.learn_summary || {};
    return result;
  }
  function todayTasks() {
    return StudyLoop.buildDailyTasks({
      progress: store().loop, courseIds: ctx.coreIds(), courseLabels: labels(), learnSummaries: summaries(),
      examDates: config.exam_dates || {}, dailyMinutes: store().loop.settings.dailyMinutes,
      now: new Date().toISOString()
    });
  }
  function renderDashboard() {
    const loop = store().loop, plan = todayTasks();
    const openWrong = Object.values(loop.wrongBook).filter(item => item.open);
    const due = Object.values(loop.reviewCards).filter(card => card.due <= new Date().toISOString());
    const diagnosticCount = Object.values(loop.diagnostics).filter(item => item.completedAt).length;
    const attemptsToday = loop.attempts.filter(item => StudyLoop.localDate(item.at) === StudyLoop.localDate(new Date().toISOString())).length;
    const examCards = (config.exams || []).map(exam => `<article class="loop-exam-card"><strong>${esc(exam.name)}</strong><span>${esc(exam.start.replace("T", " ").slice(0, 16))}–${esc(exam.end.slice(11, 16))}</span><small>${esc(exam.campus)} · ${esc(exam.building)} ${esc(exam.room)} · 座位：${esc(exam.seat)}</small></article>`).join("");
    const tasks = plan.tasks.length ? plan.tasks.map((task, index) => `<article class="loop-task-card">
      <div class="loop-task-index">${taskIcon(task.kind)}</div><div class="loop-task-copy"><div class="loop-task-meta">第 ${index + 1} 项 · 约 ${task.minutes} 分钟 · ${esc(courseName(task.courseId))}</div>
      <h3>${esc(task.title)}</h3><p>${esc(task.why)}</p><div class="loop-task-actions"><a class="action-primary" href="${esc(routeForTask(task))}">开始这一项</a><button class="button-quiet" data-loop-action="done-task" data-task-id="${esc(task.id)}">今天暂缓/已完成</button></div></div></article>`).join("") : `<div class="loop-empty"><h3>今日预算内没有新的待办</h3><p>这不等于已经掌握。可提高每日时间预算，或到习题板块做一次跨章变式检验。</p></div>`;
    return `<section class="loop-dashboard">
      <div class="loop-hero"><div><span class="eyebrow">正向提取 + 反向诊断 · 每轮重新排队</span><h1>现在先做什么，由最新证据决定</h1><p>空记录不代表零掌握，诊断也不是开始学习的门票。主动回忆与实战可以向前推进；答错后则沿已核验映射反向补漏，再回原题验证。</p></div>
      <div class="loop-hero-actions"><a class="action-primary" href="${esc(plan.tasks[0] ? routeForTask(plan.tasks[0]) : `#review/${ctx.coreIds()[0] || ""}/queue/smart`)}">开始当前最优先项</a><button data-loop-action="export">导出完整进度</button></div></div>
      <div class="loop-boundary"><strong>当前记录边界</strong><span>${esc(store().server.status)}</span><button data-loop-action="sync">立即同步</button><label class="loop-import-label">导入备份<input type="file" accept="application/json,.json" data-loop-import hidden></label></div>
      <div class="loop-metrics" aria-label="学习事件概况"><div><strong>${attemptsToday}</strong><span>今日独立作答/评分事件</span></div><div><strong>${diagnosticCount}</strong><span>已完成的小样本诊断</span></div><div><strong>${due.length}</strong><span>到期回忆卡</span></div><div><strong>${openWrong.length}</strong><span>尚未跨日稳定的错题</span></div></div>
      <nav class="context-actions" aria-label="直接进入单科主动回忆"><span class="eyebrow">不等诊断，也可以直接开始：</span>${ctx.coreIds().map(courseId => `<a class="btn-secondary" href="#review/${esc(courseId)}/queue/smart">${esc(courseName(courseId))} · 智能一轮</a>`).join("")}</nav>
      <div class="loop-dashboard-grid"><div><div class="loop-section-heading"><div><span class="eyebrow">动态任务，不是旧课表</span><h2>今日建议 · ${plan.usedMinutes}/${plan.budget} 分钟</h2></div><label>每日净学习 <input type="number" min="20" max="1440" step="30" value="${loop.settings.dailyMinutes}" data-loop-setting="dailyMinutes"> 分钟</label></div><div class="loop-task-list">${tasks}</div></div>
      <aside class="loop-side-panel"><h2>固定考程</h2>${examCards}<p class="loop-fine-print">考程来自本地清单（核对日 ${esc(config.verified_on || "待核")}）。任务分值、时限与顺序是训练设置，不是官方考制。</p><a href="#wrongbook">打开错题账本</a><button data-loop-action="export">备份学习事件与旧版记录</button></aside></div>
      <details class="loop-method"><summary>双层学习怎样运转？</summary><p><strong>正向层：</strong>看地图、遮住答案主动回忆、按红黄绿补漏，再用实战检查迁移。<strong>反向层：</strong>作答失败只沿题目已有的复习点映射生成补漏任务；补漏不会自动清错题，必须回到原题再测。错题需在不同日期两次再测成功才暂稳，之后答错会重新打开。每次作答、揭示答案、自评和再测分别记录，不把数字包装成掌握率。</p></details>
    </section>`;
  }

  function filterReviewPoints(courseId, points, mode) {
    if (!mode) return points;
    const repairIds = mode === "repair" ? StudyLoop.repairPointIds(store().loop, courseId) : [];
    const key = `${courseId}/${mode}/${repairIds.join(",")}`;
    if (!reviewSession || reviewSession.key !== key) {
      const queue = StudyLoop.buildReviewQueue(points, store().loop.reviewCards, {
        courseId, mode, now: new Date().toISOString(), newLimit: store().loop.settings.newPointsPerDay,
        sessionLimit: 12, repairPointIds: repairIds
      });
      reviewSession = { key, ids: queue.map(entry => entry.point.id) };
    }
    const byId = new Map(points.map(point => [point.id, point]));
    return reviewSession.ids.map(itemId => byId.get(itemId)).filter(Boolean);
  }
  function reviewPointRoute(courseId, pointId) {
    const route = ctx.state().route;
    return route.reviewQueue ? `#review/${encodeURIComponent(courseId)}/queue/${encodeURIComponent(route.reviewQueue)}/${encodeURIComponent(pointId)}` : `#review/${encodeURIComponent(courseId)}/point/${encodeURIComponent(pointId)}`;
  }
  function reviewControls(point, concealed) {
    if (!point) return "";
    if (concealed) return `<div class="loop-rating-panel"><strong>第二步：先脱离讲解回忆</strong><p>能说出多少、哪里卡住，先口头或纸上作答。揭示讲解后再按真实回忆质量评分。</p></div>`;
    return `<div class="loop-rating-panel"><strong>刚才的独立回忆是什么颜色？</strong><p>评分的是揭晓前的无提示回忆，不是看完讲解后的“眼熟”。单纯翻页不生成记忆卡；刚看答案后的补说也不能直接刷绿。</p><div class="loop-rating-buttons">
      <button data-loop-action="rate-review" data-rating="1" data-point-id="${esc(point.id)}">🔴 红 · 空白或核心错误</button><button data-loop-action="rate-review" data-rating="2" data-point-id="${esc(point.id)}">🟡 黄 · 磕巴或漏要点</button><button data-loop-action="rate-review" data-rating="4" data-point-id="${esc(point.id)}">🟢 绿 · 顺畅且核心完整</button></div></div>`;
  }
  function rateReview(pointId, rating) {
    const route = ctx.state().route, data = ctx.state().courseData.get(route.courseId);
    const point = data?.points?.find(item => item.id === pointId); if (!point) return;
    const numeric = Number(rating);
    store().recordAttempt({
      id: id("review"), at: new Date().toISOString(), courseId: route.courseId, itemType: "review_point", itemId: point.id,
      itemKey: `review:${route.courseId}/${point.id}`, mode: "review", result: resultForRating(numeric), verification: "self_reported",
      rating: numeric, sourceKind: point.tier || "unknown", answerStatus: point.answer_status || "unknown", evidenceStatus: point.trust || "unknown"
    });
    const points = filterReviewPoints(route.courseId, data.points, route.reviewQueue);
    const index = points.findIndex(item => item.id === pointId);
    if (route.reviewQueue && index >= 0 && index + 1 < points.length) nav(reviewPointRoute(route.courseId, points[index + 1].id));
    else if (route.reviewQueue) {
      reviewSession = null;
      if (route.reviewQueue === "repair") {
        ctx.toast("补漏评分已保存；错题仍保留，现在回到原题独立再测");
        nav(wrongbookRoute(route.courseId));
      } else {
        ctx.toast("本轮评分已保存；下一步由最新回忆与错误证据重新排队");
        nav("#dashboard");
      }
    } else ctx.refresh();
  }

  function renderWrongbook(courseId) {
    const selectedCourse = courseId || ctx.coreIds()[0] || "";
    const entries = Object.entries(store().loop.wrongBook).filter(([, item]) => item.open && item.courseId === selectedCourse).sort((a, b) => b[1].updatedAt.localeCompare(a[1].updatedAt));
    const repairIds = StudyLoop.repairPointIds(store().loop, selectedCourse);
    const courses = ctx.coreIds().map(id => `<a class="${id === selectedCourse ? "is-active" : ""}" href="${wrongbookRoute(id)}">${esc(courseName(id))}</a>`).join("");
    const rows = entries.length ? entries.map(([key, item]) => {
      const mapped = (item.reviewPointIds || []).length;
      const repair = mapped ? `<a class="btn-secondary" href="#review/${esc(selectedCourse)}/queue/repair">先补漏 · ${mapped} 个关联复习点</a>` : "";
      return `<article class="loop-wrong-card"><div><span class="eyebrow">${esc(courseName(item.courseId))} · ${esc(item.itemType)}</span><h3>${esc(item.itemId)}</h3><p>错误 ${item.misses} 次 · 再测成功日期：${item.successDates.length ? item.successDates.map(esc).join("、") : "尚无"}</p><small>${esc(item.sourceKind || "来源待核")} · ${esc(item.answerStatus || "答案状态待核")}</small><p>${mapped ? "已带出错题中保存的复习点映射；补漏后仍需回原题验证。" : "没有已核验的复习点映射，只保留原题再测，不猜测关联。"}</p></div><div class="context-actions">${repair}<button class="action-primary" data-loop-action="retest" data-item-key="${esc(key)}">不看答案再测</button></div></article>`;
    }).join("") : `<div class="loop-empty"><h3>当前课程没有待稳错题</h3><p>没有记录不等于没有薄弱点。请先在一次一题自测中留下真实作答；只保存未判分草稿不会自动记为错题。</p><a class="action-primary" href="#practice/${esc(selectedCourse)}/self">去做一次一题自测</a></div>`;
    return `<section class="loop-wrongbook"><div class="loop-page-head"><div><span class="eyebrow">失败 → 补漏 → 原题再测 · 不是第四套学习系统</span><h2>错题回练 · 不同日期两次成功才暂稳</h2><p>一次答对只记录一次成功日期；同日重复作答不会凑成两次。再次答错会重新打开。</p>${repairIds.length ? `<a class="action-primary" href="#review/${esc(selectedCourse)}/queue/repair">先修本次失败涉及的 ${repairIds.length} 个复习点</a>` : ""}</div></div><nav class="loop-chip-row" aria-label="按课程筛选错题">${courses}</nav><div class="loop-wrong-list">${rows}</div></section>`;
  }
  async function findQuestion(courseId, itemId, preferredMode, preferredChapter) {
    const index = await ctx.loadSelfTestIndex(courseId);
    const sets = (index.sets || []).slice().sort((a, b) => (a.mode === preferredMode ? -1 : 0) - (b.mode === preferredMode ? -1 : 0));
    for (const set of sets) {
      const chapters = (set.chapters || []).slice().sort((a, b) => (a.id === preferredChapter ? -1 : 0) - (b.id === preferredChapter ? -1 : 0));
      for (const chapter of chapters) {
        const data = await ctx.loadSelfTest(courseId, set.mode, chapter.id);
        const question = (data.questions || []).find(item => item.id === itemId);
        if (question) return { question, setMode: set.mode, setKind: set.kind, chapterId: chapter.id, chapterTitle: chapter.title, itemKey: `${courseId}/${set.mode}/${chapter.id}/${question.id}` };
      }
    }
    return null;
  }

  async function questionGroups(courseId, modes) {
    const index = await ctx.loadSelfTestIndex(courseId), groups = [];
    for (const set of index.sets || []) {
      if (modes && !modes.includes(set.mode)) continue;
      for (const chapter of set.chapters || []) {
        const data = await ctx.loadSelfTest(courseId, set.mode, chapter.id);
        groups.push({ setMode: set.mode, setKind: set.kind, chapterId: chapter.id, chapterTitle: chapter.title, questions: data.questions || [], durationMin: set.duration_min, title: set.title, note: set.note });
      }
    }
    return groups;
  }
  async function startDiagnostic(courseId) {
    ctx.toast("正在加载跨章诊断题…");
    let groups = await questionGroups(courseId, ["quiz_bank", "mock_practice", "drill"]);
    let entries = StudyLoop.selectDiagnostic(groups, { courseId, limit: 6 });
    if (!entries.length) { groups = await questionGroups(courseId); entries = StudyLoop.selectDiagnostic(groups, { courseId, limit: 6 }); }
    if (!entries.length) throw new Error("本科目没有可用于诊断的题目");
    session = { kind: "diagnostic", courseId, entries, index: 0, answers: {}, revealed: {}, graded: {}, confidence: {}, startedAt: new Date().toISOString() };
    session.id = store().startDiagnostic(courseId, entries); saveSession(); nav(`#session/diagnostic/${encodeURIComponent(courseId)}`);
  }
  async function startMock(courseId) {
    ctx.toast("正在加载整卷训练题…");
    const groups = await questionGroups(courseId, ["mock_practice"]);
    if (!groups.length) throw new Error("本科目没有整卷训练数据；不会用其他题集冒充正式试卷");
    const entries = [];
    for (const group of groups) for (const question of group.questions) entries.push({
      question, setMode: group.setMode, setKind: group.setKind, chapterId: group.chapterId, chapterTitle: group.chapterTitle,
      itemKey: `${courseId}/${group.setMode}/${group.chapterId}/${question.id}`
    });
    const durationMin = Number(groups[0].durationMin) || 60;
    session = { kind: "mock", courseId, entries, index: 0, answers: {}, revealed: {}, graded: {}, confidence: {}, startedAt: new Date().toISOString(), deadline: Date.now() + durationMin * 60000, durationMin, submitted: false, reviewIndex: 0 };
    session.id = store().startMock(courseId, "mock_practice", entries, durationMin); saveSession(); nav(`#session/mock/${encodeURIComponent(courseId)}`); startTicker();
  }
  async function startRetest(itemKey) {
    const wrong = store().loop.wrongBook[itemKey]; if (!wrong) return;
    // 从错题本暂存离开后，再点同一题必须恢复原会话，而不是清空已选答案。
    if (session?.kind === "retest" && session.retestOf === itemKey && session.entries?.length) {
      saveSession(); nav(`#session/retest/${encodeURIComponent(wrong.courseId)}`); return;
    }
    const entry = await findQuestion(wrong.courseId, wrong.itemId, wrong.mode, wrong.chapterId);
    if (!entry) { ctx.toast("已保留旧版错题记录，但未在新版题库定位到原题；请通过备份或旧版入口复核"); return; }
    const returnHash = location.hash.endsWith("/wrongbook") ? location.hash : wrongbookRoute(wrong.courseId);
    session = { kind: "retest", courseId: wrong.courseId, entries: [entry], index: 0, answers: {}, revealed: {}, graded: {}, confidence: {}, startedAt: new Date().toISOString(), retestOf: itemKey, returnHash, id: id("retest-session") };
    saveSession(); nav(`#session/retest/${encodeURIComponent(wrong.courseId)}`);
  }
  function sessionReturnHash(fallback = "#dashboard") {
    return session?.returnHash || (session?.kind === "retest" ? wrongbookRoute(session.courseId) : fallback);
  }
  function currentEntry() { return session?.entries?.[session.index] || null; }
  function questionForm(entry) {
    const q = entry.question, answer = session.answers[q.id];
    if (["single", "multi", "judge"].includes(q.kind)) {
      const type = q.kind === "multi" ? "checkbox" : "radio";
      return `<div class="loop-options">${(q.options || []).map(option => `<label class="loop-option"><input type="${type}" name="loop-answer" value="${esc(option.key)}" ${(q.kind === "multi" ? Array.isArray(answer) && answer.includes(option.key) : answer === option.key) ? "checked" : ""} ${session.submitted || session.graded[q.id] ? "disabled" : ""}><span><b>${esc(option.key)}</b>${esc(option.text)}</span></label>`).join("")}</div>`;
    }
    if (q.kind === "blank") return `<label class="loop-answer-field">作答<input data-loop-answer type="text" value="${esc(answer || "")}" ${session.submitted || session.graded[q.id] ? "disabled" : ""} autocomplete="off"></label>`;
    return `<label class="loop-answer-field">先独立写出定义、要点、推理或计算过程<textarea data-loop-answer rows="9" ${session.submitted || session.graded[q.id] ? "disabled" : ""}>${esc(answer || "")}</textarea></label>`;
  }
  function referenceBlock(entry) {
    const q = entry.question;
    const pointIds = Array.isArray(q.review_point_ids) ? q.review_point_ids : [];
    const courseId = entry.courseId || session.courseId;
    const pointLinks = pointIds.map(pointId => `<a class="btn-secondary" href="#review/${encodeURIComponent(courseId)}/point/${encodeURIComponent(pointId)}">回复习点 · ${esc((q.review_point_titles || {})[pointId] || pointId)}</a>`).join("");
    const failed = ["incorrect", "partial", "uncertain"].includes(session.graded[q.id]?.result);
    const repairLink = failed && pointIds.length ? `<a class="action-primary" href="#review/${encodeURIComponent(courseId)}/queue/repair">按这次失败先补漏</a>` : "";
    const source = ctx.sourceRef ? ctx.sourceRef(q) : null;
    return `<div class="loop-reference"><div class="loop-evidence-line"><span>${esc(sourceLabel(entry))}</span><span>${esc(answerStatusLabel(q))}</span></div><h3>参考答案与出处边界</h3><div>${plain(q.answer_md)}</div>${q.explanation_md ? `<details><summary>查看解析/来源说明</summary><p>${plain(q.explanation_md)}</p></details>` : ""}<p class="loop-fine-print">参考答案的来源与校订状态如上。教师材料、教材、训练整理和公开延伸不互相冒充；OCR 待校订时应回原页图核对。</p><div class="question-return-links">${repairLink}${pointLinks}${source ? `<button class="btn-secondary" data-loop-action="session-source">回原资料页核对</button>` : `<button class="btn-secondary" disabled>无可靠原页映射 · 不猜页</button>`}</div></div>`;
  }
  function selfRating(entry) {
    const q = entry.question;
    return `<div class="loop-rating-panel"><strong>对照参考后，评价刚才的独立作答</strong><p>这是主观自评，不会伪装成教师评分。请按作答当时的完整程度选择。</p><div class="loop-rating-buttons"><button data-loop-action="session-rate" data-rating="1">1 不会/偏离</button><button data-loop-action="session-rate" data-rating="2">2 只写出少量</button><button data-loop-action="session-rate" data-rating="3">3 要点基本完整</button><button data-loop-action="session-rate" data-rating="4">4 独立完整可复述</button></div></div>`;
  }
  function sessionAttempt(entry, result, verification, rating) {
    const q = entry.question;
    store().recordAttempt({
      id: id(session.kind), at: new Date().toISOString(), courseId: session.courseId, itemType: "question", itemId: q.id, itemKey: entry.itemKey,
      mode: session.kind === "mock" ? "mock" : session.kind === "retest" ? "retest" : session.kind === "diagnostic" ? "diagnostic" : "selftest",
      sessionId: session.id, result, verification, rating: rating || (result === "correct" ? 3 : result === "incorrect" ? 1 : 0),
      confidence: Number(session.confidence[q.id] || 0), sourceKind: entry.setKind || q.source_kind || "unknown", answerStatus: answerStatus(q), evidenceStatus: q.trust || "unknown",
      setMode: entry.setMode, chapterId: entry.chapterId, retestOf: session.retestOf || "",
      reviewPointIds: Array.isArray(q.review_point_ids) ? q.review_point_ids : [],
      durationSec: Math.max(0, Math.round((Date.now() - Date.parse(session.startedAt)) / 1000))
    });
    session.graded[q.id] = { result, verification, at: new Date().toISOString() }; saveSession();
  }
  function submitCurrent() {
    const entry = currentEntry(); if (!entry) return;
    const q = entry.question, answer = session.answers[q.id];
    if (!hasAnswer(answer)) { ctx.toast("请先留下真实作答；空白不会自动算错，也不能用于诊断"); return; }
    if (session.kind === "mock" && !session.submitted) { session.index = Math.min(session.entries.length - 1, session.index + 1); saveSession(); ctx.refresh(); return; }
    const correct = gradeObjective(entry, answer);
    if (correct === null) {
      session.revealed[q.id] = true; saveSession();
      store().appendEvent({ id: id("reveal"), at: new Date().toISOString(), type: "answer_revealed", courseId: session.courseId, itemId: q.id, itemKey: entry.itemKey, sessionId: session.id, detail: `${answerStatus(q)}/提交后揭示参考，等待独立自评` });
    } else sessionAttempt(entry, correct ? "correct" : "incorrect", "answer_key", correct ? 3 : 1);
    ctx.refresh();
  }
  function rateCurrent(rating) {
    const entry = currentEntry(); if (!entry) return;
    sessionAttempt(entry, resultForRating(Number(rating)), "self_reported", Number(rating));
    if (session.kind === "mock" && session.submitted) advanceMockReview(); else ctx.refresh();
  }
  function nextSessionItem() {
    const entry = currentEntry(); if (!entry) return;
    if (!session.graded[entry.question.id] && session.kind !== "mock") { ctx.toast("本题尚未判分或自评；不能直接把它算作完成"); return; }
    if (session.index + 1 < session.entries.length) { session.index += 1; saveSession(); ctx.refresh(); }
    else finishSession();
  }
  function finishSession() {
    const finishedKind = session.kind, returnHash = sessionReturnHash();
    if (session.kind === "diagnostic") {
      store().completeDiagnostic(session.id); store().markTask(`diagnostic:${session.courseId}`);
      const summary = StudyLoop.diagnosticSummary(store().loop, session.id);
      ctx.toast(`诊断已记录：${summary.attempts} 个样本；这不是全科掌握率`);
    } else if (session.kind === "mock") store().completeMock(session.id);
    else if (session.kind === "retest") store().markTask(`retest:${session.courseId}`);
    session = null; saveSession(); stopTicker(); nav(finishedKind === "retest" ? returnHash : "#dashboard");
  }
  function submitMock() {
    if (!session || session.kind !== "mock" || session.submitted) return;
    session.submitted = true; stopTicker();
    for (const entry of session.entries) {
      const answer = session.answers[entry.question.id];
      const correct = hasAnswer(answer) ? gradeObjective(entry, answer) : null;
      if (correct !== null) {
        const previous = session.index; session.index = session.entries.indexOf(entry);
        sessionAttempt(entry, correct ? "correct" : "incorrect", "answer_key", correct ? 3 : 1); session.index = previous;
      } else session.revealed[entry.question.id] = true;
    }
    const first = session.entries.findIndex(entry => !session.graded[entry.question.id]);
    session.reviewIndex = first >= 0 ? first : -1; session.index = first >= 0 ? first : 0; saveSession();
    if (first < 0) finishSession(); else ctx.refresh();
  }
  function advanceMockReview() {
    const next = session.entries.findIndex((entry, index) => index > session.index && !session.graded[entry.question.id]);
    if (next >= 0) { session.index = next; saveSession(); ctx.refresh(); } else finishSession();
  }
  function renderSession(route) {
    const kind = route.sessionKind;
    if (!session || session.kind !== kind || session.courseId !== route.courseId) {
      const title = kind === "diagnostic" ? "冷启动诊断" : kind === "mock" ? "限时综合训练" : "错题再测";
      const description = kind === "diagnostic" ? "跨章抽取 6 题，先闭卷作答。只建立小样本基线，不推断全科掌握率。" : kind === "mock" ? "使用训练题集计时作答，交卷后再揭示参考。题量、时限和结构均不是官方考制。" : "从错题账本选择一题开始；不会显示官方答案或自动推断掌握。";
      return `<section class="loop-session-start"><a href="${kind === "retest" ? wrongbookRoute(route.courseId) : "#dashboard"}">${kind === "retest" ? "← 错题回练" : "← 复习行动首页"}</a><span class="eyebrow">${kind === "mock" ? "训练卷 · 非官方考试结构" : "闭卷优先"}</span><h1>${esc(courseName(route.courseId))} · ${title}</h1><p>${description}</p>${kind === "retest" ? `<a class="action-primary" href="${wrongbookRoute(route.courseId)}">去选择错题</a>` : `<button class="action-primary" data-loop-action="${kind === "mock" ? "start-mock" : "start-diagnostic"}" data-course-id="${esc(route.courseId)}">开始${title}</button>`}</section>`;
    }
    const entry = currentEntry(); if (!entry) return `<section class="loop-empty">会话中没有题目。<a href="#dashboard">返回今日</a></section>`;
    const q = entry.question, graded = session.graded[q.id], revealed = session.revealed[q.id] || graded;
    const isMockReview = session.kind === "mock" && session.submitted;
    const progressText = isMockReview ? "交卷后逐题核对" : `第 ${session.index + 1}/${session.entries.length} 题`;
    const timer = session.kind === "mock" && !session.submitted ? `<strong class="loop-timer" id="loop-timer">--:--</strong>` : "";
    let action = "";
    if (isMockReview) action = graded ? `<button class="action-primary" data-loop-action="mock-next-review">继续核对</button>` : selfRating(entry);
    else if (graded) action = `<div class="loop-result ${graded.result}">已记录：${esc(graded.result)} · ${esc(graded.verification)}</div><button class="action-primary" data-loop-action="session-next">${session.index + 1 === session.entries.length ? "完成本组" : "下一题"}</button>`;
    else if (revealed) action = selfRating(entry);
    else action = `<div class="loop-submit-row"><label>作答前把握<select data-loop-confidence><option value="0" ${!session.confidence[q.id] ? "selected" : ""}>未标记</option><option value="1" ${session.confidence[q.id] === 1 ? "selected" : ""}>主要在猜</option><option value="2" ${session.confidence[q.id] === 2 ? "selected" : ""}>较确定</option><option value="3" ${session.confidence[q.id] === 3 ? "selected" : ""}>很确定</option></select></label><button class="action-primary" data-loop-action="session-submit">${session.kind === "mock" ? "保存本题，下一题" : "提交作答"}</button></div>`;
    return `<section class="loop-session"><header class="loop-session-head"><div><span class="eyebrow">${esc(courseName(session.courseId))} · ${session.kind === "diagnostic" ? "冷启动诊断" : session.kind === "mock" ? "限时训练（非官方考制）" : "错题再测"}</span><h1>${progressText}</h1></div><div>${timer}<button data-loop-action="leave-session">暂存并离开</button></div></header>
      ${session.kind === "mock" && !session.submitted ? `<div class="loop-mock-bar"><span>已作答 ${session.entries.filter(item => hasAnswer(session.answers[item.question.id])).length}/${session.entries.length}</span><button data-loop-action="session-prev" ${session.index === 0 ? "disabled" : ""}>上一题</button><button class="action-primary" data-loop-action="submit-mock">交卷并进入纠错</button></div>` : ""}
      <article class="loop-question"><div class="loop-question-meta"><span>${esc(entry.chapterTitle || q.chapter || "")}</span><span>${esc(sourceLabel(entry))}</span><span>${esc(answerStatusLabel(q))}</span></div><h2>${esc(q.stem)}</h2>${questionForm(entry)}${revealed ? referenceBlock(entry) : ""}${action}</article>
      <p class="loop-fine-print">作答、答案揭示、自评与再测分别记录。不要把“显示过参考”当作答对，也不要将训练自评当作教师评分。</p></section>`;
  }
  function startTicker() {
    stopTicker(); if (session?.kind !== "mock" || session.submitted) return;
    const update = () => {
      const element = document.getElementById("loop-timer"); if (!element || !session) return;
      const remaining = Math.max(0, session.deadline - Date.now()), minutes = Math.floor(remaining / 60000), seconds = Math.floor(remaining % 60000 / 1000);
      element.textContent = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
      if (remaining <= 0) { ctx.toast("训练时间已到，已交卷；未作答题不自动算错"); submitMock(); }
    };
    update(); ticker = setInterval(update, 1000);
  }
  function stopTicker() { if (ticker) clearInterval(ticker); ticker = 0; }
  function afterRender(route) {
    if (route.view === "session" && session?.kind === "mock" && !session.submitted) startTicker(); else stopTicker();
  }

  function recordSelfTestAttempt(details) {
    const q = details.question, result = details.result || (details.correct === true ? "correct" : details.correct === false ? "incorrect" : "ungraded");
    store().recordAttempt({
      id: id("selftest"), at: new Date().toISOString(), courseId: details.courseId, itemType: "question", itemId: q.id,
      itemKey: `${details.courseId}/${details.setMode}/${details.chapterId}/${q.id}`, mode: "selftest", result,
      verification: details.verification || (result === "ungraded" ? "none" : "answer_key"), rating: details.rating || (result === "correct" ? 3 : result === "incorrect" ? 1 : 0),
      sourceKind: details.sourceKind || q.source_kind || "unknown", answerStatus: answerStatus(q), evidenceStatus: q.trust || "unknown",
      setMode: details.setMode, chapterId: details.chapterId,
      reviewPointIds: Array.isArray(q.review_point_ids) ? q.review_point_ids : []
    });
  }
  function selfTestControls(details, visible) {
    if (!visible || details.objective) return "";
    const q = details.question;
    return `<div class="loop-rating-panel"><strong>主观题独立自评</strong><p>先提交草稿，再对照参考评价作答当时的表现。此评分不会冒充教师评分。</p><div class="loop-rating-buttons">${[1,2,3,4].map(rating => `<button data-loop-action="selftest-rate" data-rating="${rating}" data-question-id="${esc(q.id)}">${["1 不会/偏离","2 少量要点","3 基本完整","4 独立完整"][rating-1]}</button>`).join("")}</div></div>`;
  }
  function rateSelfTest(questionId, rating) {
    const route = ctx.state().route;
    const chapter = ctx.state().selfTestData?.chapters?.find(item => item.chapter_id === route.chapterId);
    const q = chapter?.questions?.find(item => item.id === questionId); if (!q) return;
    recordSelfTestAttempt({ courseId: route.courseId, setMode: route.selfMode, chapterId: route.chapterId, question: q, result: resultForRating(Number(rating)), verification: "self_reported", rating: Number(rating), sourceKind: ctx.state().selfTestData?.set?.kind });
    // partial 同时保留独立说明事件，避免后续界面把“部分要点”显示成完全正确。
    if (Number(rating) === 2) store().appendEvent({ id: id("partial"), at: new Date().toISOString(), type: "subjective_partial", courseId: route.courseId, itemId: q.id, sessionId: "", detail: "主观自评为部分要点；未判为完全正确" });
    ctx.toast("主观自评已独立记录"); ctx.refresh();
  }

  async function handleClick(event) {
    const button = event.target.closest("[data-loop-action]"); if (!button) return;
    const action = button.dataset.loopAction;
    try {
      button.disabled = true;
      if (action === "start-diagnostic") await startDiagnostic(button.dataset.courseId);
      else if (action === "start-mock") await startMock(button.dataset.courseId);
      else if (action === "rate-review") rateReview(button.dataset.pointId, button.dataset.rating);
      else if (action === "retest") await startRetest(button.dataset.itemKey);
      else if (action === "session-submit") submitCurrent();
      else if (action === "session-rate") rateCurrent(button.dataset.rating);
      else if (action === "session-next") nextSessionItem();
      else if (action === "session-prev") { session.index = Math.max(0, session.index - 1); saveSession(); ctx.refresh(); }
      else if (action === "submit-mock") { if (confirm("确定交卷吗？交卷后将显示参考并进入纠错。")) submitMock(); }
      else if (action === "mock-next-review") advanceMockReview();
      else if (action === "leave-session") nav(sessionReturnHash());
      else if (action === "session-source") {
        const entry = currentEntry(), source = entry && ctx.sourceRef ? ctx.sourceRef(entry.question) : null;
        if (!source) throw new Error("本题没有可靠原页映射");
        saveSession();
        nav(await ctx.evidenceRoute(session.courseId, source));
      }
      else if (action === "selftest-rate") rateSelfTest(button.dataset.questionId, button.dataset.rating);
      else if (action === "done-task") { store().markTask(button.dataset.taskId); ctx.refresh(); }
      else if (action === "export") store().export();
      else if (action === "sync") { const ok = await store().syncNow(); ctx.toast(ok ? "已与原记录合并并写入本机磁盘" : store().server.status); ctx.refresh(); }
    } catch (error) { console.error(error); ctx.toast(error.message || "操作失败；原学习记录仍保留"); }
    finally { button.disabled = false; }
  }
  function handleInput(event) {
    if (!session) return;
    if (event.target.matches("[data-loop-answer]")) { const entry = currentEntry(); if (entry) { session.answers[entry.question.id] = event.target.value; saveSession(); } }
  }
  function handleChange(event) {
    if (event.target.matches("[data-loop-import]")) {
      const file = event.target.files[0]; if (!file) return;
      store().importFile(file).then(() => { ctx.toast("备份已合并，没有覆盖删除原事件"); ctx.refresh(); }).catch(error => ctx.toast(error.message));
      event.target.value = ""; return;
    }
    if (event.target.matches("[data-loop-setting]")) {
      store().updateSettings({ dailyMinutes: Number(event.target.value) }); ctx.refresh(); return;
    }
    if (!session) return;
    const entry = currentEntry(); if (!entry) return;
    if (event.target.name === "loop-answer") {
      if (entry.question.kind === "multi") session.answers[entry.question.id] = [...document.querySelectorAll('input[name="loop-answer"]:checked')].map(input => input.value);
      else session.answers[entry.question.id] = event.target.value; saveSession();
    }
    if (event.target.matches("[data-loop-confidence]")) { session.confidence[entry.question.id] = Number(event.target.value); saveSession(); }
  }

  global.StudyLoopUI = {
    init, renderDashboard, renderWrongbook, renderSession, filterReviewPoints, reviewPointRoute, reviewControls,
    recordSelfTestAttempt, selfTestControls, afterRender,
    get session() { return session; }
  };
})(window);
