/* 道生一 · V7 四考动态指挥台
 * 教务考表 → 阶段计划 → 每日任务 → 主动学习 → 进度复盘。
 * 纯函数同时导出给 Node 测试；浏览器渲染不依赖任何框架或 CDN。
 */
(function (global) {
  "use strict";

  const DAY_MS = 86400000;
  const DEFAULT_TIMEZONE = "Asia/Shanghai";
  const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getPlanTimeZone(manifest) {
    return manifest?.study_plan?.exam_timezone || DEFAULT_TIMEZONE;
  }

  function dateKey(date = new Date(), timeZone = DEFAULT_TIMEZONE) {
    // 考程与每日学习记录统一按考试地日期记账，避免设备跨时区后出现“昨天/明天”错位。
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      }).formatToParts(date);
      const get = (type) => parts.find((p) => p.type === type)?.value;
      const y = get("year"), m = get("month"), d = get("day");
      if (y && m && d) return `${y}-${m}-${d}`;
    } catch (_) {
      // 仅在运行环境不支持该 IANA 时区时回退；正式构建会锁定 Asia/Shanghai。
    }
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function parseDate(value) {
    const m = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
    const d = new Date(year, month - 1, day);
    if (Number.isNaN(d.getTime())) return null;
    // Date 会把 2027-02-30 静默滚到 3 月；考程数据必须拒绝这种隐性归一化。
    return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day ? d : null;
  }

  function shiftDate(value, amount) {
    const d = parseDate(value);
    if (!d) return value;
    d.setDate(d.getDate() + amount);
    return dateKey(d);
  }

  function daysBetween(from, to) {
    const a = parseDate(from);
    const b = parseDate(to);
    if (!a || !b) return null;
    return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / DAY_MS);
  }

  function daysUntil(date, today = dateKey()) {
    return daysBetween(today, date);
  }

  function zonedDateTimeToUtc(dateValue, timeValue = "00:00", timeZone = DEFAULT_TIMEZONE) {
    if (!parseDate(dateValue)) return null;
    const dm = dateValue.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const tm = String(timeValue || "").match(/^(\d{2}):(\d{2})$/);
    if (!dm || !tm) return null;
    const hour = Number(tm[1]), minute = Number(tm[2]);
    if (hour > 23 || minute > 59) return null;
    const target = Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), hour, minute, 0);
    let guess = target;
    try {
      const formatter = new Intl.DateTimeFormat("en-US", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
      });
      // 先猜 UTC，再用时区实际表示校正；两次即可覆盖含 DST 的固定时区偏移。
      for (let i = 0; i < 3; i += 1) {
        const parts = formatter.formatToParts(new Date(guess));
        const get = (type) => Number(parts.find((p) => p.type === type)?.value);
        const represented = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
        const correction = target - represented;
        guess += correction;
        if (correction === 0) break;
      }
      return guess;
    } catch (_) {
      return null;
    }
  }

  function getExamTimestamp(exam, field = "exam_start", timeZone = DEFAULT_TIMEZONE) {
    if (!exam?.exam_date || !exam?.[field]) return null;
    return zonedDateTimeToUtc(exam.exam_date, exam[field], timeZone);
  }

  function formatDate(value, withYear = false) {
    const d = parseDate(value);
    if (!d) return "日期待定";
    const prefix = withYear ? `${d.getFullYear()} 年 ` : "";
    return `${prefix}${d.getMonth() + 1} 月 ${d.getDate()} 日 · ${WEEKDAYS[d.getDay()]}`;
  }

  function compactDate(value) {
    const d = parseDate(value);
    return d ? `${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}` : "—";
  }

  function getExamInfo(course, progress = {}) {
    if (!course?.exam) return null;
    // examDates 是旧版自动写入的镜像，不可反向覆盖正式考表；只有显式改期才单独存放。
    const requested = progress.examDateOverrides?.[course.id];
    const override = parseDate(requested) ? requested : null;
    return { ...course.exam, exam_date: override || course.exam.exam_date };
  }

  function getCoreCourses(manifest) {
    return (manifest?.courses || []).filter((c) => c.is_core_exam)
      .slice().sort((a, b) => (a.exam_order || 99) - (b.exam_order || 99));
  }

  function isExamEnded(manifest, course, progress = {}, now = new Date()) {
    const exam = getExamInfo(course, progress);
    const end = getExamTimestamp(exam, "exam_end", getPlanTimeZone(manifest));
    return typeof end === "number" && now.getTime() >= end;
  }

  function getNearestExam(manifest, progress = {}, today = dateKey(), now = new Date()) {
    return getCoreCourses(manifest)
      .map((course) => {
        const exam = getExamInfo(course, progress);
        return { course, exam, left: daysUntil(exam?.exam_date, today) };
      })
      .filter((x) => x.exam && x.left !== null && (x.left > 0 || (x.left === 0 && !isExamEnded(manifest, x.course, progress, now))))
      .sort((a, b) => a.left - b.left || (a.course.exam_order || 99) - (b.course.exam_order || 99))[0] || null;
  }

  function getPlanDay(manifest, value) {
    return manifest?.study_plan?.daily_plan?.find((d) => d.date === value) || null;
  }

  function getPhaseForDate(manifest, value) {
    return (manifest?.study_plan?.phases || []).find((p) => value >= p.start && value <= p.end) || null;
  }

  function resolvePlanDate(manifest, requested, today = dateKey()) {
    const plan = manifest?.study_plan;
    if (!plan) return today;
    if (requested && getPlanDay(manifest, requested)) return requested;
    if (today >= plan.plan_anchor && today <= plan.plan_end) return today;
    return today < plan.plan_anchor ? plan.plan_anchor : plan.plan_end;
  }

  function getAllPlanTasks(manifest) {
    return (manifest?.study_plan?.daily_plan || []).flatMap((day) => day.tasks.map((task) => ({ ...task, date: day.date })));
  }

  function getTaskDone(progress, id) {
    return Boolean(progress?.planTaskDone?.[id]);
  }

  function getTaskCourseIds(task) {
    const ids = Array.isArray(task?.course_ids) ? task.course_ids : [task?.course_id];
    return [...new Set(ids.filter(Boolean))];
  }

  function getTaskCourseLabels(task, courses) {
    return getTaskCourseIds(task).map((id) => {
      const course = courses.find((c) => c.id === id);
      return course?.short_name || course?.name || id;
    });
  }

  function getCoursePlanStats(manifest, progress, courseId) {
    const tasks = getAllPlanTasks(manifest).filter((t) => getTaskCourseIds(t).includes(courseId));
    const done = tasks.filter((t) => getTaskDone(progress, t.id)).length;
    return { total: tasks.length, done, pct: tasks.length ? Math.round(done * 100 / tasks.length) : 0 };
  }

  function getWrongCount(progress, courseId = null, coreIds = null) {
    return Object.values(progress?.wrongBook || {}).filter((w) => {
      if (courseId) return w.courseId === courseId;
      return !coreIds || coreIds.has(w.courseId);
    }).length;
  }

  function navigateTask(task, ctx, target = null) {
    if (!task) return;
    const { state, navigate } = ctx;
    const action = target || task;
    const courseIds = getTaskCourseIds(action).length ? getTaskCourseIds(action) : getTaskCourseIds(task);
    const courseId = action.course_id || courseIds[0] || task.course_id;
    if (action.view === "flashcards") {
      const mixed = courseIds.length > 1;
      state.fcScope = mixed ? "all" : "course";
      state.fcCourseIds = mixed ? courseIds : null;
      state.fcQueueMode = action.queue_mode || task.queue_mode || "due";
      navigate("flashcards", { courseId });
    } else if (action.view === "exam") {
      navigate("exam", { courseId, examMode: action.mode || "mock_practice" });
    } else if (action.view === "wrongbook") {
      state.wbCourseIds = courseIds.length > 1 ? courseIds : null;
      state.wbCourseFilter = courseIds.length > 1 ? "all" : courseId || "all";
      navigate("wrongbook", { courseId: courseId || state.courseId });
    } else {
      navigate("reader", { courseId, readerTab: action.tab || "two_day" });
    }
  }

  async function render(root, ctx) {
    const { state, saveProgress, navigate, toast, mdToHtml, enhanceRichContent } = ctx;
    const manifest = state.manifest;
    const core = getCoreCourses(manifest);
    const coreIds = new Set(core.map((c) => c.id));
    const plan = manifest.study_plan || {};
    const rules = plan.planning_rules || {};
    const now = ctx.now || new Date();
    const today = ctx.today || dateKey(now, getPlanTimeZone(manifest));
    const selectedDate = resolvePlanDate(manifest, state.planDate, today);
    state.planDate = selectedDate;
    const day = getPlanDay(manifest, selectedDate) || { date: selectedDate, title: "自由回补", tasks: [] };
    const phase = getPhaseForDate(manifest, selectedDate);
    const nearest = getNearestExam(manifest, state.progress, today, now);
    const allTasks = getAllPlanTasks(manifest);
    const allDone = allTasks.filter((t) => getTaskDone(state.progress, t.id)).length;
    const overallPct = allTasks.length ? Math.round(allDone * 100 / allTasks.length) : 0;
    const dayDone = day.tasks.filter((t) => getTaskDone(state.progress, t.id)).length;
    const dayMinutes = day.tasks.reduce((sum, t) => sum + (Number(t.minutes) || 0), 0);
    const dayDoneMinutes = day.tasks.filter((t) => getTaskDone(state.progress, t.id)).reduce((sum, t) => sum + (Number(t.minutes) || 0), 0);
    const nextTask = day.tasks.find((t) => !getTaskDone(state.progress, t.id));
    const focusMinutes = Number(state.progress.focusMinutesByDate?.[selectedDate] || 0);
    const focusTarget = Number(rules.daily_focus_target_minutes || 240);
    const newCardCap = Number(rules.new_cards_per_day || 24);
    const newCardsSelectedDate = Number(state.progress.newCardsByDate?.[selectedDate] || 0);
    const isViewingToday = selectedDate === today;
    const wrongCnt = getWrongCount(state.progress, null, coreIds);
    const mocksDone = core.filter((c) => state.progress.mockBest?.[c.id]).length;
    const masteredCards = Object.entries(state.progress.cards || {}).filter(([id, rec]) => coreCardSetHas(manifest, id) && (rec?.lastRating || 0) >= 3).length;
    const totalCards = manifest.stats?.core_exam_cards || core.reduce((sum, c) => sum + (c.flashcard_count || 0), 0);
    const references = (manifest.courses || []).filter((c) => c.semester === manifest.default_semester && !c.is_core_exam);

    const nearestHtml = nearest ? `
      <div class="next-exam-label"><span class="live-dot"></span>${nearest.left === 0 ? "今日开考" : "下一场考试"}</div>
      <div class="next-exam-days"><span>D</span><strong>−${nearest.left}</strong></div>
      <div class="next-exam-course">${escapeHtml(nearest.course.short_name || nearest.course.name)}</div>
      <div class="next-exam-time">${compactDate(nearest.exam.exam_date)} · ${escapeHtml(nearest.exam.exam_start)}–${escapeHtml(nearest.exam.exam_end)}</div>
      <div class="next-exam-room">${escapeHtml(nearest.exam.room)} <span>· ${escapeHtml(nearest.exam.week_label)}</span></div>` : `
      <div class="next-exam-label">四考周期</div><div class="next-exam-course">已到期末收官</div>
      <div class="next-exam-time">进度与资料仍可随时复盘</div>`;

    root.innerHTML = `
      <section class="command-hero">
        <div class="command-main">
          <div class="command-eyebrow"><span>道生一 · V7</span><i></i><span>教务考表驱动</span><i></i><span>${escapeHtml(phase?.round || "自主复习")}</span></div>
          <h1>今天，只推进下一项。</h1>
          <p class="command-date">${formatDate(selectedDate, true)} <span>·</span> ${escapeHtml(day.title)}</p>
          <p class="command-goal">${escapeHtml(phase?.goal || "按考期与弱项安排复习，保持主动提取与充足睡眠。")}</p>
          <div class="hero-actions">
            <button class="btn-primary hero-start" id="btn-next-task">${nextTask ? "开始下一项" : "今日任务已完成"}<span>→</span></button>
            <button class="btn-secondary" id="btn-start-all-fc">四科闪卡</button>
            <button class="btn-quiet" id="btn-open-wb">错题 ${wrongCnt}</button>
          </div>
          <div class="hero-micro"><span>${dayDone}/${day.tasks.length} 项完成</span><span>${dayDoneMinutes}/${dayMinutes} 分钟任务</span><span>专注 ${focusMinutes} 分钟</span></div>
        </div>
        <div class="next-exam-card">${nearestHtml}</div>
      </section>

      <section class="exam-ribbon" aria-label="四科正式考试安排">
        ${core.map((c) => {
          const exam = getExamInfo(c, state.progress);
          const left = daysUntil(exam?.exam_date, today);
          const ended = isExamEnded(manifest, c, state.progress, now);
          const status = ended ? "已考" : left === 0 ? "今天" : left > 0 ? `D-${left}` : "考期已过";
          return `<button class="exam-ribbon-item ${nearest?.course.id === c.id ? "nearest" : ""}" data-exam-cid="${c.id}" style="--c-accent:${escapeHtml(c.accent)}">
            <span class="exam-order">0${c.exam_order}</span>
            <span class="exam-ribbon-body"><strong>${escapeHtml(c.short_name || c.name)}</strong><small>${compactDate(exam.exam_date)} · ${escapeHtml(exam.exam_start)} · ${escapeHtml(exam.room)}</small></span>
            <span class="exam-countdown ${left !== null && left <= 3 && left >= 0 ? "urgent" : ""}">${status}</span>
          </button>`;
        }).join("")}
      </section>

      <section class="today-layout">
        <div class="today-main">
          <div class="section-head today-heading">
            <div><span class="section-kicker">DAILY EXECUTION</span><h2>今日执行</h2></div>
            <div class="date-stepper"><button id="btn-plan-prev" aria-label="前一天">←</button><button id="btn-plan-today">回到今天</button><button id="btn-plan-next" aria-label="后一天">→</button></div>
          </div>
          <div class="plan-date-rail" id="plan-date-rail">
            ${(plan.daily_plan || []).map((d) => {
              const done = d.tasks.filter((t) => getTaskDone(state.progress, t.id)).length;
              return `<button class="date-chip ${d.date === selectedDate ? "active" : ""} ${d.date === today ? "today" : ""}" data-plan-date="${d.date}" aria-pressed="${d.date === selectedDate}"><span>${compactDate(d.date)}</span><small>${done}/${d.tasks.length}</small></button>`;
            }).join("")}
          </div>
          <div class="task-list">
            ${day.tasks.length ? day.tasks.map((task, index) => {
              const done = getTaskDone(state.progress, task.id);
              const courseIds = getTaskCourseIds(task);
              const course = core.find((c) => c.id === task.course_id);
              const labels = getTaskCourseLabels(task, manifest.courses || []);
              const overdue = selectedDate < today && !done;
              return `<article class="execution-task ${done ? "done" : ""}" style="--c-accent:${escapeHtml(course?.accent || "#1d6f5c")}">
                <button class="task-check" data-task-done="${task.id}" aria-label="${done ? "取消完成" : "标记完成"}" aria-pressed="${done}">${done ? "✓" : String(index + 1).padStart(2, "0")}</button>
                <div class="task-copy"><div class="task-meta"><span class="task-course-labels">${labels.map((name) => `<b>${escapeHtml(name)}</b>`).join("<i>＋</i>") || "综合"}</span><span>${task.minutes || 0} 分钟</span>${task.kind === "exam" ? "<span class=\"exam-task-tag\">正式考试</span>" : overdue ? "<span class=\"overdue-tag\">待回补</span>" : ""}</div><h3>${escapeHtml(task.title)}</h3><p>${escapeHtml(task.detail)}</p>${Array.isArray(task.targets) && task.targets.length ? `<div class="task-targets">${task.targets.map((target, targetIndex) => `<button data-task-target="${task.id}" data-target-index="${targetIndex}">${escapeHtml(target.label || `目标 ${targetIndex + 1}`)} →</button>`).join("")}</div>` : ""}</div>
                <button class="task-go" data-task-go="${task.id}" aria-label="去完成 ${escapeHtml(task.title)}">→</button>
              </article>`;
            }).join("") : `<div class="card empty-day"><h3>这一天没有排定任务</h3><p class="muted">回到今天，或从阶段地图选择需要回补的一天。</p></div>`}
          </div>
        </div>

        <aside class="today-side">
          <div class="side-panel daily-score">
            <span class="section-kicker">${isViewingToday ? "TODAY AT A GLANCE" : `VIEWING ${escapeHtml(compactDate(selectedDate))}`}</span>
            <div class="daily-ring" style="--pct:${day.tasks.length ? Math.round(dayDone * 100 / day.tasks.length) : 0}"><div><strong>${day.tasks.length ? Math.round(dayDone * 100 / day.tasks.length) : 0}%</strong><span>${isViewingToday ? "当日完成" : "该日完成"}</span></div></div>
            <div class="side-stat"><span>专注记录</span><strong>${focusMinutes}<small> / ${focusTarget}m</small></strong></div>
            <div class="progress-bar"><div class="progress-fill" style="width:${Math.min(100, Math.round(focusMinutes * 100 / focusTarget))}%"></div></div>
            <div class="focus-actions"><button data-focus-delta="40">+ 补记 40m</button><button data-focus-delta="-40" ${focusMinutes <= 0 ? "disabled" : ""}>− 修正</button></div>
            <div class="side-stat"><span>${isViewingToday ? "今日新卡" : "该日新卡"}</span><strong>${Math.min(newCardsSelectedDate, newCardCap)}<small> / ${newCardCap}</small></strong></div>
            <div class="side-note">旧卡到期优先 · 新卡限量<br>先回忆，再看答案。</div>
          </div>
          <div class="side-panel whole-progress">
            <div class="side-stat"><span>全程考程</span><strong>${overallPct}%</strong></div>
            <div class="progress-bar"><div class="progress-fill" style="width:${overallPct}%"></div></div>
            <div class="whole-grid"><div><strong>${allDone}</strong><span>已完成任务</span></div><div><strong>${mocksDone}/4</strong><span>模考有成绩</span></div><div><strong>${masteredCards}</strong><span>掌握卡 / ${totalCards}</span></div><div><strong class="${wrongCnt ? "danger-text" : ""}">${wrongCnt}</strong><span>待攻克错题</span></div></div>
          </div>
        </aside>
      </section>

      <div class="section-head phase-heading"><div><span class="section-kicker">EXAM CAMPAIGN</span><h2>七阶段考程地图</h2></div><span>点击阶段查看当天任务；过去未完成任务可回补</span></div>
      <section class="phase-grid">
        ${(plan.phases || []).map((p) => {
          const pTasks = (plan.daily_plan || []).filter((d) => d.date >= p.start && d.date <= p.end).flatMap((d) => d.tasks);
          const pDone = pTasks.filter((t) => getTaskDone(state.progress, t.id)).length;
          const active = phase?.id === p.id;
          return `<button class="phase-card ${active ? "active" : ""}" data-phase-id="${p.id}"><span class="phase-round">${escapeHtml(p.round)}</span><span class="phase-dates">${compactDate(p.start)} — ${compactDate(p.end)}</span><h3>${escapeHtml(p.title)}</h3><p>${escapeHtml(p.goal)}</p><span class="phase-progress">${pDone}/${pTasks.length} 项<div class="progress-bar"><div class="progress-fill" style="width:${pTasks.length ? Math.round(pDone * 100 / pTasks.length) : 0}%"></div></div></span></button>`;
        }).join("")}
      </section>

      <div class="section-head"><div><span class="section-kicker">FOUR COURSES</span><h2>四科作战面板</h2></div><span>官方考场、倒计时、计划进度与实战入口</span></div>
      <section class="course-grid v7-course-grid">
        ${core.map((c) => {
          const exam = getExamInfo(c, state.progress);
          const left = daysUntil(exam.exam_date, today);
          const ended = isExamEnded(manifest, c, state.progress, now);
          const cp = getCoursePlanStats(manifest, state.progress, c.id);
          const best = state.progress.mockBest?.[c.id];
          const drillDone = ctx.getCourseDrillDoneCount(c.id);
          const cWrong = getWrongCount(state.progress, c.id);
          return `<article class="course-card v7-course-card" style="--c-accent:${escapeHtml(c.accent)}">
            <div class="cc-top"><div><span class="course-code">[${escapeHtml(exam.code)}] · 第 ${c.exam_order} 考</span><h3 class="cc-title">${escapeHtml(c.name)}</h3></div><span class="course-d-day ${!ended && left !== null && left <= 3 && left >= 0 ? "urgent" : ""}">${ended ? "已考" : left === 0 ? "今日" : left > 0 ? `D-${left}` : "已考"}</span></div>
            <div class="official-exam"><strong>${formatDate(exam.exam_date, true)} · ${escapeHtml(exam.exam_start)}–${escapeHtml(exam.exam_end)}</strong><span>${escapeHtml(exam.campus)} ${escapeHtml(exam.building)} · <b>${escapeHtml(exam.room)}</b></span><small>座位：${escapeHtml(exam.seat)} · 来源：教务考试安排</small></div>
            <p class="cc-tagline">${escapeHtml(c.tagline)}</p>
            <div class="course-plan-line"><span>考程任务 ${cp.done}/${cp.total}</span><span>${cp.pct}%</span></div><div class="progress-bar"><div class="progress-fill" style="width:${cp.pct}%;background:${escapeHtml(c.accent)}"></div></div>
            <div class="cc-stats"><div><div class="cc-stat-val">${c.flashcard_count}</div><div class="cc-stat-lbl">精炼闪卡</div></div><div><div class="cc-stat-val">${best ? `${best.score}分` : `${drillDone}/${c.drill_q_count}`}</div><div class="cc-stat-lbl">${best ? "模考最高分" : "压轴已练"}</div></div><div><div class="cc-stat-val ${cWrong ? "danger-text" : ""}">${cWrong}</div><div class="cc-stat-lbl">待刷错题</div></div></div>
            <div class="cc-actions"><button class="primary-act" data-act="reader" data-cid="${c.id}">精华</button><button data-act="visuals" data-cid="${c.id}">一图流</button><button data-act="cram" data-cid="${c.id}">30m 急救</button><button data-act="flashcards" data-cid="${c.id}">闪卡</button>${c.quiz_count ? `<button data-act="quiz" data-cid="${c.id}">${c.quiz_count} 原题</button>` : ""}<button data-act="drill" data-cid="${c.id}">压轴</button><button data-act="mock" data-cid="${c.id}">100 分模考</button></div>
          </article>`;
        }).join("")}
      </section>

      <details class="reference-shelf"><summary><span>资料归藏 · 不纳入本轮四考</span><small>${references.map((c) => escapeHtml(c.short_name || c.name)).join(" / ")}</small></summary><div class="no-exam-chips">${references.map((c) => `<button class="no-exam-chip" data-open-reference="${c.id}"><span class="c-dot" style="background:${escapeHtml(c.accent)}"></span><span><strong>${escapeHtml(c.name)}</strong><small>${c.flashcard_count || 0} 卡 · ${c.slide_pages || 0} 页原图 · 完整保留</small></span></button>`).join("")}</div></details>

      <div class="section-head"><div><span class="section-kicker">SHARED KNOWLEDGE</span><h2>跨科高频枢纽</h2></div><span>一处背熟，多科调用</span></div>
      <section class="hub-grid" id="cross-hubs">${(manifest.cross_hubs || []).map((h) => `<div class="hub-card"><div class="hub-title">${escapeHtml(h.title)}</div><div class="hub-tags">${h.courses.map((name) => { const c = manifest.courses.find((x) => x.name === name); return c ? `<button class="hub-tag-btn" data-hub-cid="${c.id}">${escapeHtml(c.short_name || name)} →</button>` : ""; }).join("")}</div><div class="hub-body">${mdToHtml(h.summary)}</div></div>`).join("")}</section>
    `;

    const rerender = () => render(root, ctx);
    root.querySelector("#btn-next-task")?.addEventListener("click", () => {
      if (nextTask) navigateTask(nextTask, ctx);
      else toast("本日任务已完成。可以清理错题，或按原计划收束休息。");
    });
    root.querySelector("#btn-start-all-fc")?.addEventListener("click", () => { state.fcScope = "all"; state.fcCourseIds = null; state.fcQueueMode = "due"; navigate("flashcards"); });
    root.querySelector("#btn-open-wb")?.addEventListener("click", () => { state.wbCourseIds = null; navigate("wrongbook"); });
    root.querySelector("#btn-plan-prev")?.addEventListener("click", () => { state.planDate = shiftDate(selectedDate, -1); rerender(); });
    root.querySelector("#btn-plan-next")?.addEventListener("click", () => { state.planDate = shiftDate(selectedDate, 1); rerender(); });
    root.querySelector("#btn-plan-today")?.addEventListener("click", () => { state.planDate = resolvePlanDate(manifest, today, today); rerender(); });
    root.querySelectorAll("[data-plan-date]").forEach((btn) => btn.addEventListener("click", () => { state.planDate = btn.dataset.planDate; rerender(); }));
    root.querySelectorAll("[data-phase-id]").forEach((btn) => btn.addEventListener("click", () => {
      const p = plan.phases.find((x) => x.id === btn.dataset.phaseId);
      state.planDate = today >= p.start && today <= p.end ? today : p.start;
      rerender();
    }));
    root.querySelectorAll("[data-task-done]").forEach((btn) => btn.addEventListener("click", () => {
      if (!state.progress.planTaskDone) state.progress.planTaskDone = {};
      const id = btn.dataset.taskDone;
      if (state.progress.planTaskDone[id]) delete state.progress.planTaskDone[id];
      else state.progress.planTaskDone[id] = new Date().toISOString();
      saveProgress();
      rerender();
    }));
    root.querySelectorAll("[data-task-go]").forEach((btn) => btn.addEventListener("click", () => navigateTask(day.tasks.find((t) => t.id === btn.dataset.taskGo), ctx)));
    root.querySelectorAll("[data-task-target]").forEach((btn) => btn.addEventListener("click", () => {
      const task = day.tasks.find((t) => t.id === btn.dataset.taskTarget);
      const target = task?.targets?.[Number(btn.dataset.targetIndex)];
      if (target) navigateTask(task, ctx, target);
    }));
    root.querySelectorAll("[data-focus-delta]").forEach((btn) => btn.addEventListener("click", () => {
      if (!state.progress.focusMinutesByDate) state.progress.focusMinutesByDate = {};
      const next = Math.max(0, Number(state.progress.focusMinutesByDate[selectedDate] || 0) + Number(btn.dataset.focusDelta));
      state.progress.focusMinutesByDate[selectedDate] = next;
      saveProgress();
      rerender();
    }));
    root.querySelectorAll("[data-exam-cid]").forEach((btn) => btn.addEventListener("click", () => navigate("reader", { courseId: btn.dataset.examCid, readerTab: "two_day" })));
    root.querySelectorAll("[data-open-reference]").forEach((btn) => btn.addEventListener("click", () => navigate("reader", { courseId: btn.dataset.openReference, readerTab: "two_day" })));
    root.querySelectorAll("[data-hub-cid]").forEach((btn) => btn.addEventListener("click", () => navigate("reader", { courseId: btn.dataset.hubCid, readerTab: "two_day" })));
    root.querySelectorAll(".cc-actions button").forEach((btn) => btn.addEventListener("click", () => {
      const cid = btn.dataset.cid;
      const act = btn.dataset.act;
      if (act === "reader" || act === "visuals" || act === "cram") navigate("reader", { courseId: cid, readerTab: act === "reader" ? "two_day" : act });
      else if (act === "flashcards") { state.fcScope = "course"; state.fcCourseIds = null; state.fcQueueMode = "due"; navigate("flashcards", { courseId: cid }); }
      else if (act === "quiz") navigate("exam", { courseId: cid, examMode: "quiz_bank" });
      else if (act === "drill") navigate("exam", { courseId: cid, examMode: "drill" });
      else if (act === "mock") navigate("exam", { courseId: cid, examMode: "mock_timed" });
    }));

    requestAnimationFrame(() => root.querySelector(".date-chip.active")?.scrollIntoView({ behavior: "instant", block: "nearest", inline: "center" }));
    await enhanceRichContent(root.querySelector("#cross-hubs"));
  }

  function coreCardSetHas(manifest, id) {
    if (!manifest?.__coreCardLookup) manifest.__coreCardLookup = new Set(manifest.core_exam_card_ids || []);
    return manifest.__coreCardLookup.has(id);
  }

  const api = { DAY_MS, DEFAULT_TIMEZONE, dateKey, parseDate, shiftDate, daysBetween, daysUntil, zonedDateTimeToUtc, getExamTimestamp, getPlanTimeZone, formatDate, compactDate, getExamInfo, getCoreCourses, isExamEnded, getNearestExam, getPlanDay, getPhaseForDate, resolvePlanDate, getAllPlanTasks, getTaskCourseIds, getTaskCourseLabels, getCoursePlanStats, getWrongCount, navigateTask, render };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.StudyDashboard = api;
})(typeof window !== "undefined" ? window : globalThis);
