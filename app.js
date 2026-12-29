/* ==========================================================================
   道生一 · 四考动态复习学习台 V7 SPA 核心引擎
   无框架零外部 CDN 依赖 · 本地 KaTeX / Marked / Mermaid 全离线渲染
   V7：教务考表单一数据源 · 26 天逐日任务 · 四科 FSRS 考期调度 · 移动底部导航
   阅读、刷题、模考、错题、检索与跨端备份继续复用原有稳定引擎。
   ========================================================================== */
(() => {
  "use strict";

  const STORAGE_KEY = "daoshengyi_study_studio_v3";

  // ==================== 全局应用状态 ====================
  const state = {
    manifest: null,
    backendSyncEnabled: false,
    coreCardSet: new Set(),
    autumnCardSet: new Set(),
    searchIndex: null,
    courseCache: new Map(),
    view: "source", // source | review | practice（旧路由仅作兼容跳转）
    courseId: "maogai_2023",
    sourcePage: null,
    sourceChapter: "all",
    sourceDoc: "all",
    reviewMode: "points", // points | recall
    reviewFilter: "all", // teacher | all | supplement
    reviewFocus: null,
    reviewRecallIdx: 0,
    reviewRecallFlipped: false,
    planDate: "",        // 指挥台当前查看日期（不污染正式考表）
    courseScope: "core", // core (四考) | autumn (本学期全部资料) | all (含历史归档)
    // Reader
    readerTab: "two_day", // two_day | cram | visuals | quick | final | gallery
    readerFilter: "all",  // all | formulas | points | traps | selftest
    clozeMode: false,
    tocObserver: null,
    // Gallery
    galleryChapter: "all",
    galleryQuery: "",
    galleryLimit: 120,
    gallerySlides: [],
    // Flashcards
    fcScope: "course", // course | all（all 也可由复合任务限定为指定多科）
    fcCourseIds: null,  // 复合任务的定向混刷范围；null 表示全部未考科目
    fcKind: "all",     // all | real | selftest | trap | formula | term
    fcQueueMode: "due",// due | weak | all
    fcQueue: [],
    fcIdx: 0,
    fcFlipped: false,
    // Exam / Quiz / Drill
    examMode: "mock_timed", // mock_timed | mock_practice | drill | quiz_bank
    examActive: null,       // { courseId, mode, answers, flags, revealed, selfScores, submitted, paused, secondsLeft, timerId }
    quizChapter: "all",
    quizFilter: "all",      // all | todo | wrong
    // WrongBook
    wbCourseFilter: "all",
    wbCourseIds: null,   // 复合错题任务的定向多科范围
    wbSourceFilter: "all",
    wbDrillMode: false,
    wbDrillQueue: [],
    wbDrillIdx: 0,
    wbDrillFlipped: false,
    // Spotlight
    sfKind: "all",
    sfMatches: [],
    sfFocusIdx: 0,
    // Lightbox
    lbSlides: [],
    lbIdx: 0,
    lbZoomed: false,
    // Pomodoro
    pomoMode: "focus", // focus (40m) | recall (5m)
    pomoSec: 40 * 60,
    pomoTimer: null,
    // 持久化进度（结构由 progress.js 定义；boot 起始确保该模块可用）
    progress: null,
  };

  // 进度存档结构与双端合并由独立零依赖模块 progress.js 提供（可被 Node 单元测试直接覆盖）；
  // 此处仅保留同名代理，避免应用层与测试层出现两套会漂移的规范化实现。
  let progressLibPromise = null;
  function ensureProgressLib() {
    // 老访客可能仍缓存着不含 <script src="./progress.js"> 的旧 index.html：
    // 动态补载而非直接白屏；仅在补载也失败时才报出可读故障。
    if (window.StudyProgress) return Promise.resolve();
    if (progressLibPromise) return progressLibPromise; // 并发调用共享同一次加载，避免竞态提前放行
    progressLibPromise = new Promise((resolve, reject) => {
      const el = document.createElement("script");
      el.src = "./progress.js";
      el.dataset.progressLib = "1";
      el.onload = () => (window.StudyProgress ? resolve() : reject(new Error("progress.js 内容异常，无法解析进度存档结构")));
      el.onerror = () => {
        progressLibPromise = null;
        reject(new Error("progress.js 加载失败：请联网刷新一次以更新本地缓存"));
      };
      document.head.appendChild(el);
    });
    return progressLibPromise;
  }

  function requireProgressLib() {
    if (!window.StudyProgress) {
      throw new Error("progress.js 未加载：已拒绝以未知结构写入进度，避免污染存档");
    }
    return window.StudyProgress;
  }

  function defaultProgress() {
    return requireProgressLib().defaultProgress();
  }

  function normalizeProgress(raw) {
    return requireProgressLib().normalizeProgress(raw);
  }

  function mergeProgress(localRaw, remoteRaw) {
    return requireProgressLib().mergeProgress(localRaw, remoteRaw);
  }

  // ==================== 持久化（纯静态 GitHub Pages 零报错 + 本地磁盘 API 双模同步） ====================
  let saveTimer = null;
  let pendingForce = false;

  function isLocalhostHost() {
    const h = window.location.hostname;
    return h === "127.0.0.1" || h === "localhost";
  }

  function loadLocalProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        state.progress = normalizeProgress(JSON.parse(raw));
      }
    } catch (_) {}
  }

  function hydrateExamSchedule() {
    if (!state.manifest) return;
    const before = JSON.stringify(state.progress);
    state.progress = normalizeProgress(state.progress);
    for (const course of getCoreExamCourses()) {
      if (course.exam?.exam_date) {
        // 每次启动都以最新正式考表刷新旧镜像，杜绝旧 localStorage 压住新 JSON。
        state.progress.examDates[course.id] = course.exam.exam_date;
      }
    }
    // 损坏/旧 schema 只在启动修复一次并回写，避免每次加载重复解析同一份脏数据。
    if (before !== JSON.stringify(state.progress)) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.progress)); } catch (_) {}
    }
  }

  function todayKey() {
    const timeZone = window.StudyDashboard?.getPlanTimeZone(state.manifest) || "Asia/Shanghai";
    return window.StudyDashboard?.dateKey(new Date(), timeZone) || new Date().toISOString().slice(0, 10);
  }

  function getNewCardCap() {
    return Number(state.manifest?.study_plan?.planning_rules?.new_cards_per_day || 24);
  }

  function getTodayNewCardCount() {
    const value = Number(state.progress.newCardsByDate?.[todayKey()] || 0);
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  }

  function getActiveCoreCourses() {
    // 考试结束时刻一到即退出迎考混刷；全部考后返回空数组，绝不回退成四科。
    return getCoreExamCourses().filter((course) => !window.StudyDashboard.isExamEnded(
      state.manifest, course, state.progress, new Date(),
    ));
  }

  function getActiveCoreCardSet() {
    const activeIds = new Set(getActiveCoreCourses().map((c) => c.id));
    const result = new Set();
    for (const course of getCoreExamCourses()) {
      if (!activeIds.has(course.id)) continue;
      if (Array.isArray(course.flashcard_ids)) {
        for (const id of course.flashcard_ids) result.add(id);
      } else {
        // 兼容尚未重建的旧 manifest；当前构建器会写入精确 flashcard_ids。
        for (const id of state.coreCardSet) if (id.startsWith(`${course.id}_`)) result.add(id);
      }
    }
    return result;
  }

  async function syncProgressFromServer() {
    // 仅项目自带后端默认端口执行磁盘同步；普通静态预览不探测 /api，避免无意义 404。
    if (!isLocalhostHost() || window.location.port !== "8765") {
      state.backendSyncEnabled = false;
      setSyncStatus("● 离线存档 · 跨端可同步", true);
      return;
    }
    try {
      const hRes = await fetch("/api/health", { cache: "no-store" });
      if (!hRes.ok) throw new Error("static mode");
      const hData = await hRes.json().catch(() => null);
      if (!hData || !hData.ok) throw new Error("static mode");
      state.backendSyncEnabled = true;

      const res = await fetch("/api/progress", { cache: "no-store" });
      if (!res.ok) return;
      const srv = await res.json();
      if (srv && typeof srv === "object" && (srv.updatedAt || 0) > (state.progress.updatedAt || 0)) {
        // 磁盘较新不等于本地无数据：两端各自学习后必须字段级合并，不能整档覆盖。
        state.progress = mergeProgress(state.progress, srv);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state.progress));
      }
      setSyncStatus("● 已与本地磁盘同步", true);
    } catch (_) {
      state.backendSyncEnabled = false;
      setSyncStatus("● 离线存档 · 跨端可同步", true);
    }
  }

  function saveProgress(opts = {}) {
    // pendingForce 由 pushProgressToServer 与 beforeunload beacon 共用：
    // 备份导入/清空进度必须强制覆盖磁盘，即使页面在防抖窗口内被关闭也不能退化为普通保存。
    if (opts.force) pendingForce = true;
    state.progress.updatedAt = Date.now();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.progress));
    } catch (_) {}
    updateBadges();
    if (!state.backendSyncEnabled) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const force = pendingForce;
      pendingForce = false;
      saveTimer = null;
      pushProgressToServer(force);
    }, 320);
  }

  async function pushProgressToServer(force, allowRetry = true) {
    try {
      const payload = force ? { ...state.progress, _force: true } : state.progress;
      const res = await fetch("/api/progress", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      if (data && data.stale && data.latest && typeof data.latest === "object") {
        // 磁盘拒绝旧时间戳时：合并两端后再回写一次，杜绝另一端整档覆盖本地进度。
        state.progress = mergeProgress(state.progress, data.latest);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state.progress));
        updateBadges();
        if (allowRetry) {
          await pushProgressToServer(true, false);
          setSyncStatus("● 已合并双端进度并回写", true);
        } else {
          setSyncStatus("● 已合并最新磁盘存档", true);
        }
      } else {
        setSyncStatus("● 已保存至磁盘", true);
      }
    } catch (_) {}
  }

  function flushProgressBeacon() {
    if (!state.backendSyncEnabled || !saveTimer) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      const payload = pendingForce ? { ...state.progress, _force: true } : state.progress;
      pendingForce = false;
      const blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
      navigator.sendBeacon?.("/api/progress", blob);
    } catch (_) {}
  }

  function encodeProgressSyncCode(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return "DSY1:" + btoa(bin);
  }

  function decodeProgressSyncCode(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) throw new Error("empty");
    if (trimmed.startsWith("{")) return JSON.parse(trimmed);
    const b64 = trimmed.startsWith("DSY1:") ? trimmed.slice(5).trim() : trimmed;
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function setSyncStatus(text, ok) {
    const el = document.getElementById("sync-status");
    if (el) {
      el.textContent = text;
      el.style.color = ok ? "var(--success)" : "var(--text-muted)";
    }
  }

  function toast(msg) {
    const box = document.getElementById("toast-container");
    if (!box) return;
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s";
      setTimeout(() => el.remove(), 260);
    }, 2400);
  }

  // ==================== KaTeX 保护 + Marked + 动态换肤 Mermaid 渲染引擎 ====================
  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatInlineSimple(raw) {
    // 为 markmap 节点安全保留行内粗体与公式
    let s = escapeHtml(raw);
    s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    return s;
  }

  function renderMarkmapToHtml(src) {
    const lines = src.split(/\r?\n/).filter((l) => l.trim());
    let html = '<div class="markmap-tree"><ul>';
    for (const raw of lines) {
      const hm = raw.match(/^(#{1,4})\s+(.+)$/);
      if (hm) {
        const lvl = hm[1].length;
        html += `<li style="margin-left:${(lvl - 1) * 14}px;font-weight:${lvl <= 2 ? 750 : 650};margin-top:${lvl <= 2 ? 6 : 2}px">${formatInlineSimple(hm[2])}</li>`;
        continue;
      }
      const bm = raw.match(/^(\s*)[-*]\s+(.+)$/);
      if (bm) {
        const indent = Math.floor(bm[1].length / 2);
        html += `<li style="margin-left:${(indent + 1) * 16}px">• ${formatInlineSimple(bm[2])}</li>`;
      }
    }
    html += "</ul></div>";
    return html;
  }

  function mdToHtml(md) {
    if (!md) return "";
    let src = String(md);
    const codeTokens = [];
    const mathTokens = [];

    // 1. 保护围栏代码块（含 mermaid / markmap）
    src = src.replace(/```([\w-]*)\r?\n([\s\S]*?)```/g, (_, lang, body) => {
      const idx = codeTokens.length;
      codeTokens.push({ lang: (lang || "").toLowerCase(), body });
      return `\n\n@@CODEBLOCK_${idx}@@\n\n`;
    });

    // 2. 保护行内代码
    const inlineCodeTokens = [];
    src = src.replace(/`([^`\n]+)`/g, (m) => {
      const idx = inlineCodeTokens.length;
      inlineCodeTokens.push(m);
      return `@@INLINECODE_${idx}@@`;
    });

    // 3. 保护块级公式 $$...$$ 与行内公式 $...$（避免 marked 把 _ 误判成斜体）
    src = src.replace(/\$\$([\s\S]+?)\$\$/g, (m) => {
      const idx = mathTokens.length;
      mathTokens.push(m);
      return `@@MATHBLOCK_${idx}@@`;
    });
    src = src.replace(/(?<!\\)\$([^\$\n]+?)(?<!\\)\$/g, (m) => {
      const idx = mathTokens.length;
      mathTokens.push(m);
      return `@@MATHINLINE_${idx}@@`;
    });

    // 恢复行内代码供 marked 正常渲染
    src = src.replace(/@@INLINECODE_(\d+)@@/g, (_, i) => inlineCodeTokens[Number(i)]);

    let html = window.marked ? window.marked.parse(src, { gfm: true, breaks: false }) : `<pre>${escapeHtml(src)}</pre>`;

    // 恢复数学公式（转义 HTML 尖括号避免破坏标签）
    html = html.replace(/@@MATH(?:BLOCK|INLINE)_(\d+)@@/g, (_, i) =>
      mathTokens[Number(i)].replace(/</g, "&lt;").replace(/>/g, "&gt;")
    );

    // 恢复围栏代码块（保留 mermaid 源码用于主题切换无损重绘）
    html = html.replace(/<p>@@CODEBLOCK_(\d+)@@<\/p>|@@CODEBLOCK_(\d+)@@/g, (_, a, b) => {
      const tok = codeTokens[Number(a ?? b)];
      if (tok.lang === "mermaid") {
        const rawSrc = tok.body.trim();
        return `<div class="mermaid-box"><div class="mermaid" data-mermaid-src="${encodeURIComponent(rawSrc)}">${escapeHtml(rawSrc)}</div></div>`;
      }
      if (tok.lang === "markmap") {
        return renderMarkmapToHtml(tok.body);
      }
      return `<pre><code class="lang-${escapeHtml(tok.lang)}">${escapeHtml(tok.body)}</code></pre>`;
    });

    // 修正 Markdown 相对视觉海报路径（兼容原样中文与 marked URL 编码）+ 给表格包横向滚动壳
    html = html
      .replace(/src="\.\.\/(?:学习台|%E5%AD%A6%E4%B9%A0%E5%8F%B0)\/assets\//gi, 'src="./assets/')
      .replace(/<table>/g, '<div class="table-scroll"><table>')
      .replace(/<\/table>/g, "</table></div>");
    return html;
  }

  let mermaidInitTheme = null;

  async function renderMermaidNodes(nodes) {
    if (!nodes.length || !window.mermaid) return;
    const mTheme = state.progress.theme === "dark" ? "dark" : "neutral";
    if (mermaidInitTheme !== mTheme) {
      window.mermaid.initialize({ startOnLoad: false, theme: mTheme, securityLevel: "loose" });
      mermaidInitTheme = mTheme;
    }
    try {
      await window.mermaid.run({ nodes });
    } catch (e) {
      console.warn("Mermaid warn:", e);
    }
  }

  async function rerenderAllMermaidInDom() {
    const merms = Array.from(document.querySelectorAll(".mermaid[data-mermaid-src]"));
    if (!merms.length) return;
    for (const el of merms) {
      el.removeAttribute("data-processed");
      el.textContent = decodeURIComponent(el.dataset.mermaidSrc || "");
    }
    await renderMermaidNodes(merms);
  }

  function scrollToChapterInProse(chapNum) {
    const prose = document.getElementById("reader-prose");
    if (!prose) return false;
    const targetNum = Number(chapNum);
    const headings = Array.from(prose.querySelectorAll("h2, h3"));
    const hit = headings.find((h) => {
      const txt = h.textContent || "";
      if (targetNum === 0) return txt.includes("绪论") || /第\s*0\s*章/.test(txt);
      return new RegExp(`第\\s*0?${targetNum}\\s*章`).test(txt);
    });
    if (hit) {
      hit.scrollIntoView({ behavior: "smooth", block: "start" });
      return true;
    }
    return false;
  }

  async function enhanceRichContent(container) {
    if (!container) return;
    // 1. KaTeX 渲染
    if (window.renderMathInElement) {
      try {
        window.renderMathInElement(container, {
          delimiters: [
            { left: "$$", right: "$$", display: true },
            { left: "$", right: "$", display: false },
            { left: "\\(", right: "\\)", display: false },
            { left: "\\[", right: "\\]", display: true },
          ],
          throwOnError: false,
          strict: false,
        });
      } catch (e) {
        console.warn("KaTeX warn:", e);
      }
    }
    // 2. Mermaid 渲染
    const merms = Array.from(container.querySelectorAll(".mermaid:not([data-processed])"));
    if (merms.length) await renderMermaidNodes(merms);

    // 3. 全面拦截内部相对链接为 SPA 路由跳转（零 404 断链！）
    container.querySelectorAll("a[href]").forEach((a) => {
      const rawHref = a.getAttribute("href") || "";
      if (!rawHref || rawHref.startsWith("http://") || rawHref.startsWith("https://") || rawHref.startsWith("#")) return;
      const href = decodeURIComponent(rawHref);

      if (href.includes("_压轴拉分专训.md")) {
        a.onclick = (e) => { e.preventDefault(); navigate("exam", { courseId: state.courseId, examMode: "drill" }); };
      } else if (href.includes("_期末模拟卷.md")) {
        a.onclick = (e) => { e.preventDefault(); navigate("exam", { courseId: state.courseId, examMode: "mock_timed" }); };
      } else if (href.includes("_随堂测验原题全集.md")) {
        a.onclick = (e) => { e.preventDefault(); navigate("exam", { courseId: state.courseId, examMode: "quiz_bank" }); };
      } else if (href.includes("_最终复习资料.md") || href.includes("_综合复习资料.md")) {
        a.onclick = (e) => { e.preventDefault(); navigate("reader", { courseId: state.courseId, readerTab: "final" }); };
      } else if (href.includes("_期末速查.md")) {
        a.onclick = (e) => { e.preventDefault(); navigate("reader", { courseId: state.courseId, readerTab: "quick" }); };
      } else if (href.includes("01_两日通关精华.md") || href.includes("00_闭环总览.md")) {
        a.onclick = (e) => { e.preventDefault(); navigate("reader", { courseId: state.courseId, readerTab: "two_day" }); };
      } else if (/_第(\d+)章_.*\.md/i.test(href)) {
        const chapNum = Number(href.match(/_第(\d+)章_/i)[1]);
        a.onclick = async (e) => {
          e.preventDefault();
          if (state.view === "reader" && state.readerTab === "final") {
            if (!scrollToChapterInProse(chapNum)) toast(`已定位至第 ${chapNum} 章`);
          } else {
            await navigate("reader", { courseId: state.courseId, readerTab: "final", jumpChap: chapNum });
          }
        };
      } else if (href.includes("Python基础作业")) {
        a.onclick = (e) => {
          e.preventDefault();
          toast("全部 6 次官方实验与期末报告核心考点已完整融入本课精华、压轴专训与模拟卷附卷");
        };
      } else if (href.endsWith(".md") || href.startsWith("./") || href.startsWith("../")) {
        a.onclick = (e) => {
          e.preventDefault();
          toast(`本地资料路径：${href}（全部核心内容已同步至学习台各视图）`);
        };
      }
    });

    // 4. 正文内嵌高清海报点击直达缩放灯箱
    const proseImgs = Array.from(container.querySelectorAll(".prose img, img[data-zoomable]"));
    if (proseImgs.length) {
      const imgSlides = proseImgs.map((im, i) => ({
        is_visual: true,
        title: im.alt || `高清知识图谱 ${i + 1}`,
        img_url: im.getAttribute("src"),
        text: im.dataset.desc || im.alt || "点击图片或按 Z 键放大至 165% 查看细节。",
      }));
      proseImgs.forEach((im, i) => {
        im.onclick = () => openLightbox(imgSlides, i);
      });
    }
  }

  // ==================== 数据按需加载 ====================
  async function loadCourse(courseId) {
    if (state.courseCache.has(courseId)) return state.courseCache.get(courseId);
    const res = await fetch(`./data/courses/${encodeURIComponent(courseId)}.json`, { cache: "no-cache" });
    if (!res.ok) throw new Error(`加载课程数据失败: ${courseId}`);
    const data = await res.json();
    state.courseCache.set(courseId, data);
    return data;
  }

  async function ensureSearchIndex() {
    if (state.searchIndex) return state.searchIndex;
    const res = await fetch("./data/search_index.json", { cache: "no-cache" });
    const records = res.ok ? await res.json() : [];
    const coreIds = new Set(getCoreExamCourses().map((c) => c.id));
    state.searchIndex = records.filter((x) => coreIds.has(x.c));
    return state.searchIndex;
  }

  function getCoreExamCourses() {
    const list = state.manifest?.courses || [];
    const core = list.filter((c) => c.is_core_exam);
    return core.length ? core : list.filter((c) => c.semester === "2026秋");
  }

  function getNoExamCourses() {
    return (state.manifest?.courses || []).filter((c) => c.exam_status === "no_exam");
  }

  function getAutumnCourses() {
    return (state.manifest?.courses || []).filter((c) => c.semester === "2026秋");
  }

  function getVisibleCourses() {
    if (!state.manifest) return [];
    if (state.courseScope === "all") return state.manifest.courses;
    if (state.courseScope === "autumn") return getAutumnCourses();
    return getCoreExamCourses();
  }

  // ==================== 主题 / 字号 / 侧栏 / 徽章 ====================
  function applyThemeAndFont() {
    document.documentElement.setAttribute("data-theme", state.progress.theme || "warm");
    document.documentElement.setAttribute("data-font", state.progress.font || "md");
    document.querySelectorAll("[data-theme-btn]").forEach((b) =>
      b.classList.toggle("active", b.dataset.themeBtn === state.progress.theme)
    );
    document.querySelectorAll("[data-font-btn]").forEach((b) =>
      b.classList.toggle("active", b.dataset.fontBtn === state.progress.font)
    );
  }

  function renderSidebarCourses() {
    const list = document.getElementById("sidebar-courses");
    if (!list || !state.manifest) return;
    const courses = getCoreExamCourses();
    const semBtn = document.getElementById("btn-toggle-semester");
    if (semBtn) {
      if (state.courseScope === "all") {
        semBtn.textContent = `全部 (${state.manifest.courses.length})`;
      } else if (state.courseScope === "autumn") {
        semBtn.textContent = `全资料 (${getAutumnCourses().length})`;
      } else {
        semBtn.textContent = `迎考 (${getCoreExamCourses().length})`;
      }
    }
    list.innerHTML = courses
      .map((c) => {
        const done = (c.schedule_ids || []).filter((id) => state.progress.scheduleDone[id]).length;
        const pct = c.schedule_count ? `${done}/${c.schedule_count}` : `${c.chapter_count}章`;
        const prioText = c.priority === "ARCHIVE" ? pct : (c.priority === "NO_EXAM" ? "免考" : (c.priority === "REFERENCE" ? "归藏" : c.priority));
        return `
          <button class="course-nav-btn ${c.id === state.courseId ? "active" : ""}" data-cid="${c.id}" style="--c-accent:${c.accent}">
            <span class="c-dot"></span>
            <span class="c-name" title="${escapeHtml(c.name)}">${escapeHtml(c.name)}</span>
            <span class="c-prio ${c.priority}">${prioText}</span>
          </button>`;
      })
      .join("");
    list.querySelectorAll(".course-nav-btn").forEach((btn) => {
      btn.onclick = () => {
        const cid = btn.dataset.cid;
        const nextView = ["source", "review", "practice"].includes(state.view) ? state.view : "source";
        navigate(nextView, { courseId: cid, sourcePage: null, sourceDoc: "all" });
        closeMobileSidebar();
      };
    });
  }

  function updateBadges() {
    const coreIds = new Set(getCoreExamCourses().map((c) => c.id));
    const wrongCount = Object.values(state.progress.wrongBook || {}).filter((w) => coreIds.has(w.courseId)).length;
    const wbEl = document.getElementById("badge-wrong-count");
    if (wbEl) {
      wbEl.textContent = String(wrongCount);
      wbEl.classList.toggle("hidden", wrongCount === 0);
    }
    // 徽标表示“今日应做”而非把所有未学新卡一次性压给用户。
    const now = Date.now();
    const activeSet = getActiveCoreCardSet();
    let learnedDue = 0;
    for (const [cid, rec] of Object.entries(state.progress.cards || {})) {
      if (!activeSet.has(cid)) continue;
      if (rec && (!rec.dueAt || rec.dueAt <= now)) learnedDue++;
    }
    const unlearned = [...activeSet].filter((id) => !state.progress.cards[id]).length;
    const newAllowance = Math.min(unlearned, Math.max(0, getNewCardCap() - getTodayNewCardCount()));
    const dueCount = learnedDue + newAllowance;
    const dueEl = document.getElementById("badge-due-cards");
    if (dueEl) dueEl.textContent = String(dueCount);
  }

  function closeMobileSidebar() {
    document.getElementById("sidebar")?.classList.remove("open");
    document.getElementById("sidebar-scrim")?.classList.remove("visible");
  }

  function openMobileSidebar() {
    document.getElementById("sidebar")?.classList.add("open");
    document.getElementById("sidebar-scrim")?.classList.add("visible");
  }

  function cleanupObserversAndTimersOnLeave(nextView) {
    if (state.tocObserver) {
      state.tocObserver.disconnect();
      state.tocObserver = null;
    }
    if (nextView !== "exam" && state.examActive?.timerId) {
      clearInterval(state.examActive.timerId);
      state.examActive.timerId = null;
    }
  }

  // ==================== URL Hash 路由（支持浏览器前进/后退与刷新定位） ====================
  let suppressHashSync = false;

  function buildHashForCurrentState() {
    const cid = encodeURIComponent(state.courseId);
    if (state.view === "review") return `#review/${cid}/${encodeURIComponent(state.reviewMode)}`;
    if (state.view === "practice") return `#practice/${cid}/${encodeURIComponent(state.examMode)}`;
    if (state.view === "source") {
      const page = state.sourcePage ? `/page/${encodeURIComponent(state.sourceChapter)}/${encodeURIComponent(state.sourcePage)}` : "";
      const doc = state.sourceDoc && state.sourceDoc !== "all" ? `/doc/${encodeURIComponent(state.sourceDoc)}` : "";
      return `#source/${cid}${page}${doc}`;
    }
    return `#source/${cid}`;
  }

  function syncUrlHash() {
    if (suppressHashSync) return;
    const nextHash = buildHashForCurrentState();
    if (window.location.hash !== nextHash) {
      try {
        window.history.pushState(null, "", nextHash);
      } catch (_) {
        window.location.hash = nextHash;
      }
    }
  }

  function parseHashRoute() {
    const raw = (window.location.hash || "").replace(/^#\/?/, "").trim();
    if (!raw) return null;
    const parts = raw.split("/").map((x) => decodeURIComponent(x));
    let view = parts[0];
    const opts = {};
    if (parts[1] && state.manifest?.courses?.some((c) => c.id === parts[1])) opts.courseId = parts[1];
    // 旧书签不再打开旧计划产品，只映射到对应主链。
    if (view === "dashboard") view = "source";
    if (view === "reader") {
      view = parts[2] === "gallery" ? "source" : "review";
      if (parts[2] === "gallery") { opts.sourceChapter = parts[3] || "all"; opts.sourcePage = parts[4] || null; }
    }
    if (view === "flashcards") { view = "review"; opts.reviewMode = "recall"; }
    if (view === "exam") { view = "practice"; opts.examMode = parts[2] || "mock_practice"; }
    if (view === "wrongbook") { view = "practice"; opts.examMode = "wrongbook"; }
    if (!["source", "review", "practice"].includes(view)) return null;
    if (view === "source" && parts[2] === "page") {
      opts.sourceChapter = parts[3] || "all";
      opts.sourcePage = parts[4] || null;
      if (parts[5] === "doc") opts.sourceDoc = parts[6] || "all";
    }
    if (view === "source" && parts[2] === "doc") opts.sourceDoc = parts[3] || "all";
    if (view === "review" && parts[2] && ["points", "recall"].includes(parts[2])) opts.reviewMode = parts[2];
    if (view === "practice" && parts[2] && ["mock_timed", "mock_practice", "drill", "quiz_bank", "wrongbook"].includes(parts[2])) opts.examMode = parts[2];
    return { view, opts };
  }

  // ==================== 路由导航 ====================
  async function navigate(view, opts = {}) {
    if (view === "dashboard") view = "source";
    if (view === "reader") view = opts.readerTab === "gallery" ? "source" : "review";
    if (view === "flashcards") { view = "review"; opts.reviewMode = "recall"; }
    if (view === "exam") view = "practice";
    if (view === "wrongbook") { view = "practice"; opts.examMode = "wrongbook"; }
    cleanupObserversAndTimersOnLeave(view);

    state.view = view;
    if (opts.courseId && opts.courseId !== state.courseId) {
      state.courseId = opts.courseId;
      state.galleryChapter = "all";
      state.galleryQuery = "";
      state.galleryLimit = 120;
      state.quizChapter = "all";
      state.quizFilter = "all";
      state.readerFilter = "all";
      state.sourcePage = null;
      state.sourceChapter = "all";
      state.sourceDoc = "all";
      state.reviewFocus = null;
      state.reviewRecallIdx = 0;
      state.reviewRecallFlipped = false;
    } else if (opts.courseId) {
      state.courseId = opts.courseId;
    }
    if (opts.sourcePage !== undefined) state.sourcePage = opts.sourcePage;
    if (opts.sourceChapter !== undefined) state.sourceChapter = opts.sourceChapter;
    if (opts.sourceDoc !== undefined) state.sourceDoc = opts.sourceDoc;
    if (opts.reviewMode) state.reviewMode = opts.reviewMode;
    if (opts.reviewFilter) state.reviewFilter = opts.reviewFilter;
    if (opts.point) { state.reviewFocus = opts.point; state.reviewMode = "points"; }
    if (opts.readerTab) state.readerTab = opts.readerTab;
    if (opts.readerFilter) state.readerFilter = opts.readerFilter;
    if (opts.examMode) state.examMode = opts.examMode;

    state.progress.lastCourse = state.courseId;
    state.progress.lastView = view;
    if (!opts.skipHash) syncUrlHash();

    document.querySelectorAll(".nav-item, .mobile-tab").forEach((b) => {
      const active = b.dataset.view === view;
      b.classList.toggle("active", active);
      if (active) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });
    renderSidebarCourses();

    const curCourseMeta = (state.manifest?.courses || []).find((c) => c.id === state.courseId);
    const bc = document.getElementById("topbar-breadcrumb");
    const viewLabels = {
      source: `资料 · ${curCourseMeta?.name || ""}`,
      review: `复习点 · ${curCourseMeta?.name || ""}`,
      practice: `习题 · ${curCourseMeta?.name || ""}`,
    };
    if (bc) bc.textContent = viewLabels[view] || "";

    const root = document.getElementById("view-root");
    root.innerHTML = '<div class="loading-state">加载中...</div>';

    try {
      if (view === "source") await renderSource(root, opts);
      else if (view === "review") await renderReview(root, opts);
      else if (view === "practice") await renderPractice(root, opts);
    } catch (err) {
      console.error(err);
      root.innerHTML = `<div class="card"><h3>页面加载异常</h3><p class="muted">${escapeHtml(err.message)}</p></div>`;
    }
    if (!opts.sec && !opts.qid && opts.jumpChap === undefined) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }

  // ==================== 三主链：资料 → 复习点 → 习题 ====================
  function coreOf(course) {
    return course?.core || {
      source: { status: "pending", headline: "资料待整理", documents: [], evidence: [], references: [] },
      review: { status: "pending", headline: "复习点待整理", points: [], pending: [] },
      practice: { status: "pending", headline: "习题待整理", sets: [], note: "本课程未纳入四考三主链。" },
    };
  }

  function sourceStatusLabel(status) {
    return { ready: "资料已接入", partial: "部分资料已接入", pending: "待补资料", legacy_only: "暂存训练", available: "可查看", available_text: "正文可读", transcription_only: "人工转写可读", verified_summary: "已核验摘要", calibrated_summary: "校订提要能读", metadata_only: "仅来源说明", historical_reference: "历史参考" }[status] || status;
  }

  function coreChainHeader(course, active, note = "") {
    const core = coreOf(course);
    const counts = {
      source: core.source?.documents?.length || 0,
      review: core.review?.points?.length || 0,
      practice: (core.practice?.sets || []).reduce((n, s) => n + (s.count || 0), 0),
    };
    return `<section class="core-course-header core-${escapeHtml(active)}-header">
      <div class="core-course-title-row">
        <div><div class="core-kicker">课程学习</div><h1>${escapeHtml(course.name)}</h1></div>
        <span class="core-status ${core.source?.status || "pending"}">${escapeHtml(sourceStatusLabel(core.source?.status))}</span>
      </div>
      <nav class="core-chain-nav" aria-label="课程三主链">
        <button class="core-chain-tab ${active === "source" ? "active" : ""}" data-core-view="source"><b>01</b><span>资料</span><small>${counts.source} 份可读资料</small></button>
        <button class="core-chain-tab ${active === "review" ? "active" : ""}" data-core-view="review"><b>02</b><span>复习点</span><small>${counts.review} 条可回源</small></button>
        <button class="core-chain-tab ${active === "practice" ? "active" : ""}" data-core-view="practice"><b>03</b><span>习题</span><small>${counts.practice} 道练习</small></button>
      </nav>
      ${note ? `<p class="core-chain-note">${escapeHtml(note)}</p>` : ""}
    </section>`;
  }

  function bindCoreChain(root, course) {
    root.querySelectorAll("[data-core-view]").forEach((btn) => {
      btn.onclick = () => navigate(btn.dataset.coreView, { courseId: course.id, sourcePage: null, sourceDoc: "all" });
    });
  }

  function flattenSourcePages(course) {
    const out = [];
    for (const ch of course.gallery || []) {
      for (const doc of ch.docs || []) {
        for (const page of doc.pages || []) {
          out.push({ ...page, ch_num: ch.chapter_num, ch_title: ch.chapter_title,
            doc_label: doc.label, pdf_name: doc.pdf_name, rel_dir: doc.rel_dir || "", doc_key: doc.doc_key || page.doc_key || doc.pdf_name || doc.label,
            source_pdf_url: doc.source_pdf_url || "", source_pdf_pages: doc.source_pdf_pages || [],
            source_pdf_source_pages: doc.source_pdf_source_pages || [] });
        }
      }
    }
    return out;
  }

  function sourcePageButton(point, label = "回本源页", staticBadge = false) {
    const page = point?.pdf_page || point?.pages?.[0];
    if (!page) return "";
    if (point?.source_access === "evidence") {
      return `<button class="btn-ghost" data-source-excerpt="${escapeHtml(point.id || "")}">↗ ${staticBadge ? "核验教材" : "资料证据"} p.${escapeHtml(page)}</button>`;
    }
    return `<button class="btn-ghost source-jump" data-source-page="${escapeHtml(page)}" data-source-ch="${escapeHtml(point.chapter_num ?? "")}" data-source-doc="${escapeHtml(point.doc_key || point.pdf_name || point.rel_dir || "")}">↗ ${label} p.${escapeHtml(page)}</button>`;
  }

  function sourcePdfPageNumber(page) {
    const physical = Number(page?.index);
    const sourcePages = (page?.source_pdf_source_pages || []).map(Number);
    const mapped = sourcePages.indexOf(physical);
    if (mapped >= 0) return mapped + 1;
    return Math.max(1, physical - Number(page?.source_pdf_pages?.[0] || 1) + 1);
  }

  function renderSourceViewer(container, course, opts = {}) {
    const pages = flattenSourcePages(course);
    if (!pages.length) {
      container.innerHTML = `<div class="source-empty-viewer"><strong>原始页图暂无可公开显示内容</strong><p class="muted">请查看上方来源说明；原始照片或教材PDF补入后，在此按页核验。</p></div>`;
      return;
    }
    let candidates = pages;
    if (state.sourceDoc && state.sourceDoc !== "all") {
      const byDoc = pages.filter((p) => p.doc_key === state.sourceDoc || p.doc_label === state.sourceDoc || p.pdf_name === state.sourceDoc || p.rel_dir === state.sourceDoc || p.doc_key === `${state.sourceDoc}.pdf`);
      if (byDoc.length) candidates = byDoc;
    }
    if (state.sourceChapter !== "all" && state.sourceChapter !== "") {
      const byChapter = candidates.filter((p) => String(p.ch_num) === String(state.sourceChapter));
      if (byChapter.length) candidates = byChapter;
    }
    let current = candidates[0];
    if (opts.sourcePage || state.sourcePage) {
      const wanted = Number(opts.sourcePage || state.sourcePage);
      current = candidates.find((p) => Number(p.index) === wanted) || current;
    }
    if (!current) return;
    state.sourcePage = current.index;
    state.sourceChapter = String(current.ch_num);
    state.sourceDoc = current.doc_key;
    const docPages = pages.filter((p) => p.doc_key === current.doc_key);
    const docOptions = [...new Map(pages.map((p) => [p.doc_key, p])).values()];
    const pointCount = (coreOf(course).source?.evidence || []).filter((p) => (p.pages || []).map(Number).includes(Number(current.index))).length;
    container.innerHTML = `<div class="source-viewer-card">
      <div class="source-viewer-toolbar">
        <label>来源文件<select id="source-doc-select">${docOptions.map((p) => `<option value="${escapeHtml(p.doc_key)}" ${p.doc_key === current.doc_key ? "selected" : ""}>${escapeHtml(p.pdf_name || p.doc_label)}</option>`).join("")}</select></label>
        <label>页码<select id="source-page-select">${docPages.map((p) => `<option value="${p.index}" ${Number(p.index) === Number(current.index) ? "selected" : ""}>PDF 第 ${p.index} 页</option>`).join("")}</select></label>
        <span class="source-page-count">${docPages.findIndex((p) => p.index === current.index) + 1} / ${docPages.length}${pointCount ? ` · 本页 ${pointCount} 个教师/题目映射` : ""}</span>
        ${current.source_pdf_url ? `<a class="btn-secondary source-pdf-deep-link" data-physical-page="${current.index}" data-pdf-page="${sourcePdfPageNumber(current)}" href="${escapeHtml(current.source_pdf_url)}#page=${sourcePdfPageNumber(current)}" target="_blank" rel="noopener noreferrer">打开PDF分册 · 原${current.index}页 / 分册${sourcePdfPageNumber(current)}页</a>` : ""}
      </div>
      <div class="source-page-layout">
        <div class="source-page-image-wrap">${current.local_only || !current.img_url ? `<div class="source-no-image">原图仅在本地保留<br><small>OCR文字仍可读</small></div>` : `<img id="source-page-image" src="${current.img_url}" alt="${escapeHtml(current.pdf_name || current.doc_label)} 第${current.index}页" loading="eager">`}</div>
        <div class="source-ocr"><div class="source-ocr-title">第 ${current.ch_num} 章 · ${escapeHtml(current.doc_label)} · PDF p.${current.index}</div><pre>${escapeHtml(current.text || current.preview || "本页为图像或公式页，无大段OCR文本")}</pre><button class="btn-secondary" id="source-open-lightbox">放大原图与OCR</button></div>
      </div>
      <div class="source-viewer-actions"><button class="btn-ghost" id="source-prev-page">← 上一页</button><button class="btn-ghost" id="source-next-page">下一页 →</button></div>
    </div>`;
    const choosePage = (page) => {
      const found = pages.find((p) => p.doc_key === current.doc_key && Number(p.index) === Number(page));
      if (!found) return;
      state.sourcePage = found.index; state.sourceChapter = String(found.ch_num); state.sourceDoc = found.doc_key;
      syncUrlHash(); renderSourceViewer(container, course);
    };
    container.querySelector("#source-doc-select").onchange = (e) => {
      const found = pages.find((p) => p.doc_key === e.target.value);
      if (found) { state.sourceDoc = found.doc_key; state.sourcePage = found.index; state.sourceChapter = String(found.ch_num); syncUrlHash(); renderSourceViewer(container, course); }
    };
    container.querySelector("#source-page-select").onchange = (e) => choosePage(e.target.value);
    const idx = docPages.findIndex((p) => p.index === current.index);
    container.querySelector("#source-prev-page").onclick = () => { if (idx > 0) choosePage(docPages[idx - 1].index); };
    container.querySelector("#source-next-page").onclick = () => { if (idx + 1 < docPages.length) choosePage(docPages[idx + 1].index); };
    container.querySelector("#source-open-lightbox").onclick = () => openLightbox([current], 0);
    container.querySelector("#source-page-image")?.addEventListener("click", () => openLightbox([current], 0));
  }

  function sourceEvidenceExcerptHtml(source, item) {
    const rows = source.evidence_excerpts?.[item.id] || [];
    if (!rows.length) return "";
    return `<details class="source-page-evidence" id="excerpt-${escapeHtml(item.id)}"><summary>核验教材 ${rows.map((row) => `p.${row.page}`).join("、")} · 限量摘录</summary><div class="source-page-evidence-body">${rows.map((row) => `<section><h4>教材 PDF 物理页 p.${row.page} <span class="muted">${escapeHtml(row.extraction || "教材文本")}</span></h4><p>${escapeHtml(row.excerpt || "本页暂无可公开核验摘录。")}</p></section>`).join("")}<p class="muted">仅公开与复习点直接相关的限量文字，整本教材与全书OCR不公开；摘录须结合原书上下文理解。</p></div></details>`;
  }

  async function renderSource(root, opts = {}) {
    const course = await loadCourse(state.courseId);
    const core = coreOf(course);
    const source = core.source || {};
    const documents = source.documents || [];
    const evidence = source.evidence || [];
    const sourcePages = flattenSourcePages(course);
    const evidenceChapters = [...new Set(evidence.map((item) => item.chapter || "未分章"))];
    const firstTextbookEvidence = evidence.find((item) => source.evidence_excerpts?.[item.id]?.length);
    root.innerHTML = `${coreChainHeader(course, "source", source.headline)}
      <div class="core-boundary"><strong>来源边界</strong><span>${escapeHtml(source.boundary || "未提供来源说明。")}</span></div>
      <section class="core-section"><div class="core-section-heading"><h2>资料清单</h2><span class="muted">原件、转写、历史参考和待补资料分开标记</span></div>
        <div class="source-document-grid">${documents.map((doc) => `<article class="source-document ${doc.status}">
          <div class="source-document-top"><span class="source-kind">${escapeHtml({ textbook_evidence: "教材证据", textbook: "教材PDF", teacher_transcript: "教师串讲", teacher_lecture: "教师录音提要", teacher_questions: "教师题库", teacher_courseware: "教师课件", course_pdf: "课程PDF", teacher_reference: "教师资料", historical_reference: "历史参考", pending: "待补资料", reference: "参考资料" }[doc.kind] || "资料")}</span><span class="trust-badge trust-${escapeHtml(doc.trust || "D")}">${escapeHtml(doc.trust || "D")}级</span></div>
          <h3>${escapeHtml(doc.title)}</h3><p>${escapeHtml(doc.note || "")}</p>
          <div class="source-document-meta">${doc.page_count ? `${doc.page_count} 页 · ` : ""}${doc.card_count ? `${doc.card_count} 条映射 · ` : ""}${doc.exercise_count ? `${doc.exercise_count} 道课后题 · ` : ""}${escapeHtml(sourceStatusLabel(doc.status))}</div>
          ${doc.content_md ? `<details class="source-document-reader"><summary>阅读校订内容</summary><div class="prose">${mdToHtml(doc.content_md)}</div></details>` : ""}
          ${doc.status === "available" && ["teacher_courseware", "course_pdf", "textbook"].includes(doc.kind) && course.gallery?.length ? `<button class="btn-secondary" data-source-doc="${escapeHtml(doc.file_name || doc.id)}">查看对应页图</button>` : ""}
          ${doc.source_pdf_url ? `<a class="btn-secondary" href="${escapeHtml(doc.source_pdf_url)}" target="_blank" rel="noopener noreferrer">打开PDF分册</a>` : ""}
          ${doc.chapters?.some((ch) => ch.source_pdf_url) ? `<div class="source-chapter-pdfs">${doc.chapters.filter((ch) => ch.source_pdf_url).map((ch) => `<a href="${escapeHtml(ch.source_pdf_url)}" target="_blank" rel="noopener noreferrer">第${escapeHtml(ch.chapter_num)}章 · 原${ch.source_pdf_pages?.[0]}—${ch.source_pdf_pages?.[1]}页</a>`).join("")}</div>` : ""}
          ${doc.kind === "textbook_evidence" && firstTextbookEvidence ? `<button class="btn-ghost" data-source-excerpt="${escapeHtml(firstTextbookEvidence.id)}">查看教材页证据与限量摘录</button>` : ""}
        </article>`).join("")}</div>
      </section>
      ${source.references?.length ? `<section class="core-section"><div class="core-section-heading"><h2>法规与导则证据</h2><span class="muted">官方链接仅作依据，不替代教材正文</span></div><div class="source-reference-list">${source.references.map((ref) => `<a class="source-reference" href="${escapeHtml(ref.url)}" target="_blank" rel="noopener noreferrer"><strong>${escapeHtml(ref.title)}</strong><span>${escapeHtml(ref.note)}</span></a>`).join("")}</div></section>` : ""}
      ${sourcePages.length ? `<section class="core-section"><div class="core-section-heading"><h2>资料页图与文字</h2><span class="muted">仅显示已允许公开且实际存在的页图</span></div><div id="source-viewer"></div></section>` : ""}
      ${source.transcription_md ? `<details class="source-transcription"><summary>${escapeHtml(source.transcription_title || "查看教师题库人工转写（原始照片未提供）")}</summary><div class="prose">${mdToHtml(source.transcription_md)}</div></details>` : ""}
      <section class="core-section"><div class="core-section-heading"><h2>重点位置映射</h2><span class="muted">${evidence.length} 条记录 · 点击页码回看，点击复习点进入整理</span></div>
        ${evidence.length ? `<div class="source-evidence-groups">${evidenceChapters.map((chapter, chapterIdx) => { const items = evidence.filter((item) => (item.chapter || "未分章") === chapter); return `<details class="source-evidence-chapter" ${chapterIdx === 0 ? "open" : ""}><summary><span>${escapeHtml(chapter)}</span><span class="muted">${items.length} 条</span></summary><div class="source-evidence-list">${items.map((item) => `<article class="source-evidence-item" id="evidence-${escapeHtml(item.id)}"><div><div class="source-evidence-title">${escapeHtml(item.title)}</div><div class="muted">${escapeHtml(item.chapter || "")} · ${escapeHtml(item.loc || "")}</div></div><div class="source-evidence-actions">${sourcePageButton(item, "回本源页", true)}${item.id && (core.review.points || []).some((p) => p.id === item.id) ? `<button class="btn-ghost" data-source-review="${escapeHtml(item.id)}">复习点 →</button>` : ""}</div>${sourceEvidenceExcerptHtml(source, item)}</article>`).join("")}</div></details>`; }).join("")}</div>` : `<div class="core-empty">暂无可核验的重点位置映射。补入本源后再生成，不用旧综合稿填充。</div>`}
      </section>`;
    bindCoreChain(root, course);
    const sourceViewer = root.querySelector("#source-viewer");
    if (sourceViewer) renderSourceViewer(sourceViewer, course, opts);
    root.querySelectorAll("[data-source-doc]").forEach((btn) => {
      if (btn.classList.contains("source-jump")) return;
      btn.onclick = () => { state.sourceDoc = btn.dataset.sourceDoc; state.sourcePage = null; state.sourceChapter = "all"; syncUrlHash(); renderSource(root); };
    });
    root.querySelectorAll("[data-source-page]").forEach((btn) => {
      btn.onclick = () => { state.sourcePage = Number(btn.dataset.sourcePage); state.sourceChapter = btn.dataset.sourceCh || "all"; if (btn.dataset.sourceDoc) state.sourceDoc = btn.dataset.sourceDoc; syncUrlHash(); renderSource(root); };
    });
    root.querySelectorAll("[data-source-review]").forEach((btn) => {
      btn.onclick = () => navigate("review", { courseId: course.id, point: btn.dataset.sourceReview, reviewMode: "points", reviewFilter: "all" });
    });
    root.querySelectorAll("[data-source-excerpt]").forEach((btn) => {
      btn.onclick = () => {
        const details = document.getElementById(`excerpt-${btn.dataset.sourceExcerpt}`);
        if (details) {
          const group = details.closest(".source-evidence-chapter");
          if (group) group.open = true;
          details.open = true;
          details.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      };
    });
    await enhanceRichContent(root);
  }

  function reviewPointSourceButton(point) {
    const page = point?.pdf_page || point?.pages?.[0];
    if (!page) return "";
    if (point?.source_access === "evidence") return `<button class="btn-ghost" data-review-evidence="${escapeHtml(point.id)}">↗ 资料证据 · 教材 p.${escapeHtml(page)}</button>`;
    return `<button class="btn-ghost" data-review-source="${escapeHtml(point.id)}" data-page="${escapeHtml(page)}" data-doc="${escapeHtml(point.doc_key || point.pdf_name || point.rel_dir || "")}">↗ 回本源 p.${escapeHtml(page)}</button>`;
  }

  async function openEvidenceFromReview(course, pointId) {
    await navigate("source", { courseId: course.id, sourcePage: null, sourceDoc: "all", sourceChapter: "all" });
    const target = document.getElementById(`evidence-${pointId}`);
    if (!target) return;
    const group = target.closest("details");
    if (group) group.open = true;
    const excerpt = document.getElementById(`excerpt-${pointId}`);
    if (excerpt) excerpt.open = true;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
  }

  function renderReviewRecall(container, course, points) {
    if (!points.length) { container.innerHTML = `<div class="core-empty">暂无可回忆的已核验复习点。</div>`; return; }
    state.reviewRecallIdx = Math.max(0, Math.min(state.reviewRecallIdx, points.length - 1));
    const point = points[state.reviewRecallIdx];
    container.innerHTML = `<div class="recall-shell"><div class="recall-progress">复习点 ${state.reviewRecallIdx + 1} / ${points.length} · 先回忆，再揭晓</div><article class="recall-card" id="recall-card"><div class="muted">${escapeHtml(point.chapter)} · ${escapeHtml(point.tag)}</div><h2>${mdToHtml(point.title)}</h2>${state.reviewRecallFlipped ? `<div class="recall-answer prose">${mdToHtml(point.content_md)}</div>` : `<div class="recall-hint">闭眼或口述完整要点，再点击下方揭晓</div>`}</article><div class="recall-actions"><button class="btn-ghost" id="recall-prev">← 上一条</button><button class="btn-primary" id="recall-flip">${state.reviewRecallFlipped ? "收起答案" : "显示整理答案"}</button><button class="btn-ghost" id="recall-next">下一条 →</button></div>${reviewPointSourceButton(point)}</div>`;
    container.querySelector("#recall-flip").onclick = () => { state.reviewRecallFlipped = !state.reviewRecallFlipped; renderReviewRecall(container, course, points); };
    container.querySelector("#recall-prev").onclick = () => { state.reviewRecallIdx = (state.reviewRecallIdx - 1 + points.length) % points.length; state.reviewRecallFlipped = false; renderReviewRecall(container, course, points); };
    container.querySelector("#recall-next").onclick = () => { state.reviewRecallIdx = (state.reviewRecallIdx + 1) % points.length; state.reviewRecallFlipped = false; renderReviewRecall(container, course, points); };
    container.querySelector("[data-review-source]")?.addEventListener("click", (e) => {
      const b = e.currentTarget; navigate("source", { courseId: course.id, sourcePage: Number(b.dataset.page), sourceDoc: b.dataset.doc || "all", sourceChapter: "all" });
    });
    container.querySelector("[data-review-evidence]")?.addEventListener("click", (e) => openEvidenceFromReview(course, e.currentTarget.dataset.reviewEvidence));
  }

  async function renderReview(root, opts = {}) {
    const course = await loadCourse(state.courseId);
    const core = coreOf(course);
    const review = core.review || {};
    const allPoints = review.points || [];
    if (state.reviewMode === "recall") {
      root.innerHTML = `${coreChainHeader(course, "review", review.headline)}<div class="review-mode-bar"><button class="btn-ghost" id="review-back-points">← 返回复习点排版</button><span class="muted">不安排每日配额，只按本源顺序主动提取</span></div><div id="review-recall"></div>`;
      bindCoreChain(root, course);
      root.querySelector("#review-back-points").onclick = () => navigate("review", { courseId: course.id, reviewMode: "points" });
      renderReviewRecall(root.querySelector("#review-recall"), course, allPoints);
      await enhanceRichContent(root); return;
    }
    const filter = state.reviewFilter || "all";
    const points = filter === "teacher" ? allPoints.filter((p) => p.tier === "teacher" || p.tier === "lecture") : filter === "supplement" ? allPoints.filter((p) => p.tier === "supplement") : allPoints;
    const chapters = [...new Set(points.map((p) => p.chapter || "未分章"))];
    root.innerHTML = `${coreChainHeader(course, "review", review.headline)}
      <div class="review-toolbar"><div class="toolbar-group"><button class="pill ${filter === "all" ? "active" : ""}" data-review-filter="all">全部 (${allPoints.length})</button><button class="pill ${filter === "teacher" ? "active" : ""}" data-review-filter="teacher">教师内容 (${allPoints.filter((p) => p.tier === "teacher" || p.tier === "lecture").length})</button><button class="pill ${filter === "supplement" ? "active" : ""}" data-review-filter="supplement">补充整理 (${allPoints.filter((p) => p.tier === "supplement").length})</button></div><button class="btn-secondary" id="review-start-recall" ${allPoints.length ? "" : "disabled"}>主动回忆</button></div>
      ${review.pending?.length ? `<div class="core-boundary pending"><strong>待补边界</strong><span>${review.pending.map(escapeHtml).join("；")}</span></div>` : ""}
      ${points.length ? `<div class="review-chapter-list">${chapters.map((chapter, chapterIdx) => `<details class="review-chapter" ${chapterIdx === 0 || (opts.point && points.some((p) => p.id === opts.point && p.chapter === chapter)) ? "open" : ""}><summary><span>${escapeHtml(chapter)}</span><span class="muted">${points.filter((p) => p.chapter === chapter).length} 条</span></summary><div class="review-point-list">${points.filter((p) => p.chapter === chapter).map((point) => `<article class="review-point" id="point-${escapeHtml(point.id)}"><div class="review-point-head"><div><span class="trust-badge trust-${escapeHtml(point.trust || "C")}">${escapeHtml(point.trust || "C")}级</span> <span class="tag">${escapeHtml(point.tag)}</span><h3>${mdToHtml(point.title)}</h3></div>${reviewPointSourceButton(point)}</div><div class="review-point-content prose">${mdToHtml(point.content_md)}</div><div class="review-point-source">出处：${escapeHtml(point.source_title || "课程资料")}${point.loc ? ` · ${escapeHtml(point.loc)}` : ""}</div></article>`).join("")}</div></details>`).join("")}</div>` : `<div class="core-empty"><h2>${escapeHtml(review.headline || "复习点待补")}</h2><p>补入资料并完成页码、答案和来源级别核验后，这里才会出现内容。</p></div>`}`;
    bindCoreChain(root, course);
    root.querySelectorAll("[data-review-filter]").forEach((btn) => { btn.onclick = () => { state.reviewFilter = btn.dataset.reviewFilter; renderReview(root); }; });
    root.querySelector("#review-start-recall")?.addEventListener("click", () => { state.reviewRecallIdx = 0; state.reviewRecallFlipped = false; navigate("review", { courseId: course.id, reviewMode: "recall" }); });
    root.querySelectorAll("[data-review-source]").forEach((btn) => { btn.onclick = () => navigate("source", { courseId: course.id, sourcePage: Number(btn.dataset.page), sourceDoc: btn.dataset.doc || "all", sourceChapter: "all" }); });
    root.querySelectorAll("[data-review-evidence]").forEach((btn) => { btn.onclick = () => openEvidenceFromReview(course, btn.dataset.reviewEvidence); });
    await enhanceRichContent(root);
    const focus = opts.point || state.reviewFocus;
    if (focus) { document.getElementById(`point-${focus}`)?.scrollIntoView({ behavior: "smooth", block: "start" }); state.reviewFocus = null; }
  }

  async function renderPractice(root, opts = {}) {
    const course = await loadCourse(state.courseId);
    const core = coreOf(course);
    const practice = core.practice || {};
    const sets = practice.sets || [];
    if (state.examMode !== "wrongbook" && !sets.some((s) => s.mode === state.examMode)) state.examMode = sets[0]?.mode || "wrongbook";
    const wrongCount = Object.values(state.progress.wrongBook || {}).filter((w) => w.courseId === course.id).length;
    root.innerHTML = `${coreChainHeader(course, "practice", practice.headline)}
      <div class="core-boundary"><strong>习题边界</strong><span>${escapeHtml(practice.note || "题目按来源和训练属性分开；正式考试结构未公布时不作推断。")}</span></div>
      <div class="practice-set-bar">${sets.map((set) => `<button class="practice-set ${state.examMode === set.mode ? "active" : ""}" data-practice-mode="${escapeHtml(set.mode)}"><strong>${escapeHtml(set.title)}</strong><span>${set.count || 0} 题 · ${set.kind === "teacher_source" ? "本源题" : set.kind === "textbook" ? "教材原题" : set.kind === "training" ? "训练题" : set.kind === "curated_textbook" ? "校订补充" : "暂存"}</span><small>${escapeHtml(set.note || "")}</small></button>`).join("")}<button class="practice-set wrongbook-set ${state.examMode === "wrongbook" ? "active" : ""}" data-practice-mode="wrongbook"><strong>错题回练</strong><span>${wrongCount} 题 · 本课程</span><small>只作为习题内部的查漏补缺，不单独占主导航。</small></button></div>
      <div id="practice-stage"></div>`;
    bindCoreChain(root, course);
    root.querySelectorAll("[data-practice-mode]").forEach((btn) => { btn.onclick = () => { state.examActive = null; state.wbDrillMode = false; navigate("practice", { courseId: course.id, examMode: btn.dataset.practiceMode }); }; });
    const stage = root.querySelector("#practice-stage");
    if (state.examMode === "wrongbook") {
      state.wbCourseIds = [course.id]; state.wbCourseFilter = course.id;
      await renderWrongBook(stage);
    } else if (sets.length) {
      await renderExam(stage, { ...opts, embedded: true });
    } else {
      stage.innerHTML = `<div class="core-empty">暂无可交互习题。补入本源并核验题目后再开放。</div>`;
    }
    await enhanceRichContent(root);
  }

  // ==================== 兼容旧引擎：以下函数只被三主链内部复用 ====================
  function getCourseDrillDoneCount(courseId) {
    const dp = state.progress.drillProgress || {};
    const prefix = `${courseId}_d_`;
    let done = 0;
    for (const [qid, rec] of Object.entries(dp)) {
      if (!qid.startsWith(prefix) || !rec) continue;
      if (rec.revealed || typeof rec.selfScore === "number" || Object.keys(rec.checkedRubrics || {}).length > 0) {
        done++;
      }
    }
    return done;
  }

  function daysUntilDateStr(dateStr) {
    return dateStr ? window.StudyDashboard.daysUntil(dateStr, todayKey()) : null;
  }

  // V7：独立考程渲染器；本文件继续负责阅读、闪卡、刷题与错题引擎。
  async function renderDashboard(root) {
    return window.StudyDashboard.render(root, {
      state, saveProgress, navigate, toast, mdToHtml, enhanceRichContent,
      getCourseDrillDoneCount,
    });
  }

  // ==================== 视图 2：两日精读台（无损嵌套挖空 + 无抖动打卡 + 滚动目录 + 原图画廊） ====================
  function getClozeUnits(proseEl) {
    if (!proseEl) return [];
    const all = Array.from(proseEl.querySelectorAll("td strong, li strong, p strong, td .katex, li .katex, p .katex"));
    return all.filter((el) => {
      if (el.closest("blockquote, summary, h1, h2, h3, h4")) return false;
      // 若 .katex 嵌套在 <strong> 内，由外层 <strong> 统一作为单个挖空单元
      if (el.classList.contains("katex") && el.closest("strong")) return false;
      return true;
    });
  }

  function updateClozeCounter(proseEl) {
    const pill = document.getElementById("cloze-stat-pill");
    if (!pill || !proseEl) return;
    const units = getClozeUnits(proseEl);
    const revealed = units.filter((u) => u.classList.contains("cloze-revealed")).length;
    pill.textContent = `已显影 ${revealed} / ${units.length}`;
  }

  async function renderReader(root, opts = {}) {
    if (state.tocObserver) {
      state.tocObserver.disconnect();
      state.tocObserver = null;
    }

    const course = await loadCourse(state.courseId);
    // 针对无两日精华的历史归档课程做无副作用回退，不污染用户偏好的 state.readerTab
    let activeTab = state.readerTab;
    if ((activeTab === "two_day" || activeTab === "cram") && !course.two_day?.raw_md) {
      activeTab = course.final_md ? "final" : (course.quick_md ? "quick" : "gallery");
    } else if (activeTab === "quick" && !course.quick_md) {
      activeTab = course.two_day?.raw_md ? "two_day" : (course.final_md ? "final" : "gallery");
    } else if (activeTab === "final" && !course.final_md) {
      activeTab = course.two_day?.raw_md ? "two_day" : "gallery";
    }

    const sched = course.two_day?.schedule || [];
    const doneCount = sched.filter((s) => state.progress.scheduleDone[s.id]).length;
    const totalSlides = (course.gallery || []).reduce((a, g) => a + g.docs.reduce((b, d) => b + d.page_count, 0), 0);
    const visualPosters = course.visual_posters || [];
    if (activeTab === "visuals" && visualPosters.length === 0) {
      activeTab = course.two_day?.raw_md ? "two_day" : (course.final_md ? "final" : "quick");
    }
    if (activeTab === "gallery" && totalSlides === 0) {
      activeTab = course.two_day?.raw_md ? "two_day" : (course.final_md ? "final" : "quick");
    }

    const noExamBanner = !course.is_core_exam && course.semester === state.manifest.default_semester ? `
      <div class="no-exam-banner no-print">
        <span>📦 <strong>资料归藏模式</strong>：${escapeHtml(course.exam_note || "本课不纳入本轮四考，全部笔记与原图完整保留供查阅。")}</span>
        <button class="chip-mini" id="btn-back-core-dash">← 返回四考指挥台</button>
      </div>` : "";

    const cramQuickBanner = (activeTab === "cram" && course.is_core_exam) ? `
      <div class="cram-sheet-banner no-print">
        <div><strong>⚡ 考前 30 分钟急救速切</strong>：一键切换四门迎考课的核心公式 + 视觉一图流 + 红黑榜 + 自测卡</div>
        <div class="cram-quick-pills">
          ${getCoreExamCourses().map((c) => `
            <button class="pill ${c.id === course.id ? "active" : ""}" data-cram-cid="${c.id}">${escapeHtml(c.name.replace("毛泽东思想和中国特色社会主义理论体系概论", "毛概").replace("人工智能时代的环境工程创新", "AI环工"))}</button>
          `).join("")}
        </div>
      </div>` : "";

    const cramVisualStrip = (activeTab === "cram" && visualPosters.length) ? `
      <div class="cram-visuals-strip no-print" id="cram-visuals-strip">
        ${visualPosters.map((vp, idx) => `
          <button class="cram-visual-mini" data-cram-vidx="${idx}">
            <img src="${vp.img_url}" alt="${escapeHtml(vp.title)}" loading="lazy" />
            <div>
              <div class="cram-visual-mini-title">🎨 ${escapeHtml(vp.title)}</div>
              <div class="cram-visual-mini-sub">点击展开高清大图（支持 165% 缩放）</div>
            </div>
          </button>`).join("")}
      </div>` : "";

    root.innerHTML = `
      ${noExamBanner}
      <div class="reader-header">
        <div class="reader-title-wrap">
          <h1>${escapeHtml(course.name)}</h1>
          <div class="sub">${escapeHtml(course.teacher)} · ${escapeHtml(course.semester)} · ${escapeHtml(course.exam_weight || `${course.chapter_count} 章`)}</div>
        </div>
        <div class="reader-tabs">
          ${course.two_day?.raw_md ? `<button class="pill ${activeTab === "two_day" ? "active" : ""}" data-rtab="two_day">★ 两日通关精华</button>` : ""}
          ${visualPosters.length ? `<button class="pill ${activeTab === "visuals" ? "active" : ""}" data-rtab="visuals">🎨 视觉一图流 (${visualPosters.length})</button>` : ""}
          ${course.two_day?.raw_md ? `<button class="pill ${activeTab === "cram" ? "active" : ""}" data-rtab="cram">⚡ 考前30m急救</button>` : ""}
          ${course.quick_md ? `<button class="pill ${activeTab === "quick" ? "active" : ""}" data-rtab="quick">📋 一页速查</button>` : ""}
          ${course.final_md ? `<button class="pill ${activeTab === "final" ? "active" : ""}" data-rtab="final">📚 完整底库（深查）</button>` : ""}
          ${totalSlides > 0 ? `<button class="pill ${activeTab === "gallery" ? "active" : ""}" data-rtab="gallery">🖼️ 原图画廊 (${totalSlides})</button>` : ""}
        </div>
      </div>
      ${cramQuickBanner}
      ${cramVisualStrip}

      <div id="reader-body"></div>
    `;

    root.querySelector("#btn-back-core-dash")?.addEventListener("click", () => navigate("dashboard"));
    root.querySelectorAll("[data-cram-cid]").forEach((b) => {
      b.onclick = () => navigate("reader", { courseId: b.dataset.cramCid, readerTab: "cram" });
    });
    root.querySelectorAll("[data-cram-vidx]").forEach((b) => {
      b.onclick = () => openVisualLightbox(visualPosters, Number(b.dataset.cramVidx));
    });
    root.querySelectorAll("[data-rtab]").forEach((b) => {
      b.onclick = () => {
        state.readerTab = b.dataset.rtab;
        syncUrlHash();
        renderReader(root);
      };
    });

    const body = root.querySelector("#reader-body");
    if (activeTab === "visuals") {
      renderVisualPosters(body, course, opts);
      return;
    }
    if (activeTab === "gallery") {
      renderGallery(body, course, opts);
      return;
    }

    let mdSource = "";
    if (activeTab === "two_day") {
      if (state.readerFilter === "all") {
        mdSource = course.two_day.raw_md;
      } else {
        const picked = course.two_day.sections.filter((s) => s.kind === state.readerFilter);
        mdSource = picked.length ? picked.map((s) => s.md).join("\n\n---\n\n") : course.two_day.raw_md;
      }
    } else if (activeTab === "cram") {
      const cramSecs = (course.two_day?.sections || []).filter((s) => ["formulas", "traps", "selftest"].includes(s.kind));
      mdSource = `# ⚡ ${course.name} · 考前 30 分钟急救单\n\n> 进考场前仅看这三块：**① 硬核公式/定级/定位铁律 → ② 易错红黑榜防踩坑 → ③ 闭眼快过考前自测 10 问**。可开启「挖空背诵」或直接「打印 A4」带去考场外速览。\n\n---\n\n` +
        (cramSecs.length ? cramSecs.map((s) => s.md).join("\n\n---\n\n") : course.two_day.raw_md);
    } else if (activeTab === "quick") {
      mdSource = course.quick_md;
    } else {
      mdSource = course.final_md;
    }

    const filterBar = activeTab === "two_day" ? `
      <div class="toolbar-group">
        <button class="pill ${state.readerFilter === "all" ? "active" : ""}" data-rf="all">全览</button>
        <button class="pill ${state.readerFilter === "formulas" ? "active" : ""}" data-rf="formulas">公式·定级·定位</button>
        <button class="pill ${state.readerFilter === "points" ? "active" : ""}" data-rf="points">阅卷采分点</button>
        <button class="pill ${state.readerFilter === "traps" ? "active" : ""}" data-rf="traps">易错红黑榜</button>
        <button class="pill ${state.readerFilter === "selftest" ? "active" : ""}" data-rf="selftest">考前自测</button>
      </div>` : `<div class="toolbar-group"><span class="muted" style="font-size:12.5px">${activeTab === "cram" ? "⚡ 极速急救视图：仅保留核心公式表 + 易错红黑榜 + 考前自测 10 问" : (activeTab === "final" ? "提示：完整底库仅用于模考错题定向深查，按 Ctrl+K 可瞬间定位任意段落" : "一页紧凑速查模式")}</span></div>`;

    const schedHtml = (activeTab === "two_day" && sched.length && course.is_core_exam) ? `
      <div class="schedule-tracker" id="schedule-tracker">
        <div class="sched-top">
          <strong id="sched-progress-title">✅ 两日冲刺 ${sched.length} 时段进度打卡（已完成 ${doneCount}/${sched.length}）</strong>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${course.quiz_bank?.length ? `<button class="chip-mini" id="btn-go-quiz">🔥 刷${course.quiz_bank.length}随堂原题</button>` : ""}
            ${course.drill_pack ? `<button class="chip-mini" id="btn-go-drill">🏆 压轴拉分专训 (${course.drill_pack.question_count})</button>` : ""}
            ${course.mock_exam ? `<button class="chip-mini" id="btn-go-mock">📝 去做100分模拟卷</button>` : ""}
          </div>
        </div>
        <div class="sched-grid">
          ${sched.map((s) => {
            const checked = !!state.progress.scheduleDone[s.id];
            // 绝不做 72 字符硬切以免劈断 $...$ 公式，改为清理链接/粗体后由 CSS 3 行柔和截断
            const cleanTask = s.task
              .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
              .replace(/\*\*/g, "");
            return `
              <label class="sched-item ${checked ? "done" : ""}" title="${escapeHtml(cleanTask)}">
                <input type="checkbox" data-sched-id="${s.id}" ${checked ? "checked" : ""} />
                <div>
                  <div class="sched-slot">${escapeHtml(s.slot)}${s.hours ? ` · ${escapeHtml(s.hours)}` : ""}</div>
                  <div class="sched-task">${escapeHtml(cleanTask)}</div>
                </div>
              </label>`;
          }).join("")}
        </div>
      </div>` : "";

    body.innerHTML = `
      <div class="reader-toolbar no-print">
        ${filterBar}
        <div class="toolbar-group">
          <button class="cloze-toggle-btn ${state.clozeMode ? "active" : ""}" id="btn-cloze-toggle" title="一键遮盖所有加粗关键词与公式，点击即可显影检验记忆">
            🧠 ${state.clozeMode ? "挖空背诵：已开启" : "挖空背诵模式"}
          </button>
          ${state.clozeMode ? `<span class="cloze-stat-pill" id="cloze-stat-pill">已显影 0 / 0</span><button class="btn-ghost" id="btn-cloze-reveal-all">全部显影</button><button class="btn-ghost" id="btn-cloze-hide-all">全部复遮</button>` : ""}
          <button class="btn-ghost" id="btn-print-a4" title="无干扰排版直接打印或另存为 PDF">🖨️ 打印 A4</button>
        </div>
      </div>
      ${schedHtml}
      <div class="reader-layout">
        <aside class="toc-panel no-print">
          <div class="toc-title">本页目录导航</div>
          <div id="reader-toc"></div>
        </aside>
        <article class="prose-card">
          <div class="prose ${state.clozeMode ? "cloze-on" : ""}" id="reader-prose">${mdToHtml(mdSource)}</div>
        </article>
      </div>
    `;

    // 无抖动局部打卡更新（绝不销毁正文、绝不丢失滚动位置与挖空进度！）
    body.querySelectorAll("[data-sched-id]").forEach((cb) => {
      cb.onchange = () => {
        if (cb.checked) state.progress.scheduleDone[cb.dataset.schedId] = true;
        else delete state.progress.scheduleDone[cb.dataset.schedId];
        cb.closest(".sched-item")?.classList.toggle("done", cb.checked);
        const nowDone = sched.filter((x) => state.progress.scheduleDone[x.id]).length;
        const titleEl = body.querySelector("#sched-progress-title");
        if (titleEl) titleEl.textContent = `✅ 两日冲刺 ${sched.length} 时段进度打卡（已完成 ${nowDone}/${sched.length}）`;
        saveProgress();
        renderSidebarCourses();
      };
    });

    body.querySelector("#btn-go-quiz")?.addEventListener("click", () => navigate("exam", { courseId: course.id, examMode: "quiz_bank" }));
    body.querySelector("#btn-go-drill")?.addEventListener("click", () => navigate("exam", { courseId: course.id, examMode: "drill" }));
    body.querySelector("#btn-go-mock")?.addEventListener("click", () => navigate("exam", { courseId: course.id, examMode: "mock_timed" }));
    body.querySelectorAll("[data-rf]").forEach((b) => {
      b.onclick = () => { state.readerFilter = b.dataset.rf; renderReader(root); };
    });

    const proseEl = body.querySelector("#reader-prose");

    // 挖空开关原地切换（不重载正文与图表！）
    const bindClozeToolbar = () => {
      body.querySelector("#btn-cloze-toggle").onclick = () => {
        state.clozeMode = !state.clozeMode;
        proseEl.classList.toggle("cloze-on", state.clozeMode);
        if (!state.clozeMode) {
          proseEl.querySelectorAll(".cloze-revealed").forEach((el) => el.classList.remove("cloze-revealed"));
        }
        toast(state.clozeMode ? "已开启挖空背诵：点击任意灰块即可显影答案" : "已恢复正常精读模式");
        // 仅局部刷新右侧工具按钮区
        const rightGrp = body.querySelector("#btn-cloze-toggle").parentElement;
        rightGrp.innerHTML = `
          <button class="cloze-toggle-btn ${state.clozeMode ? "active" : ""}" id="btn-cloze-toggle" title="一键遮盖所有加粗关键词与公式，点击即可显影检验记忆">
            🧠 ${state.clozeMode ? "挖空背诵：已开启" : "挖空背诵模式"}
          </button>
          ${state.clozeMode ? `<span class="cloze-stat-pill" id="cloze-stat-pill">已显影 0 / 0</span><button class="btn-ghost" id="btn-cloze-reveal-all">全部显影</button><button class="btn-ghost" id="btn-cloze-hide-all">全部复遮</button>` : ""}
          <button class="btn-ghost" id="btn-print-a4" title="无干扰排版直接打印或另存为 PDF">🖨️ 打印 A4</button>
        `;
        bindClozeToolbar();
        if (state.clozeMode) updateClozeCounter(proseEl);
      };
      body.querySelector("#btn-cloze-reveal-all")?.addEventListener("click", () => {
        getClozeUnits(proseEl).forEach((el) => el.classList.add("cloze-revealed"));
        updateClozeCounter(proseEl);
      });
      body.querySelector("#btn-cloze-hide-all")?.addEventListener("click", () => {
        proseEl.querySelectorAll(".cloze-revealed").forEach((el) => el.classList.remove("cloze-revealed"));
        updateClozeCounter(proseEl);
      });
      body.querySelector("#btn-print-a4").onclick = () => window.print();
    };
    bindClozeToolbar();

    await enhanceRichContent(body.querySelector("#schedule-tracker"));
    await enhanceRichContent(proseEl);
    if (state.clozeMode) updateClozeCounter(proseEl);

    // 嵌套公式无损挖空点击委托（排除标题/导语/折叠标题；若 .katex 在 <strong> 内则统一显影外层 <strong>）
    proseEl.addEventListener("click", (e) => {
      if (!state.clozeMode) return;
      if (e.target.closest("blockquote, summary, h1, h2, h3, h4, a")) return;
      let target = e.target.closest("strong, .katex");
      if (!target || !proseEl.contains(target)) return;
      if (target.classList.contains("katex") && target.closest("strong")) {
        target = target.closest("strong");
      }
      if (!target.closest("td, li, p")) return;
      target.classList.toggle("cloze-revealed");
      updateClozeCounter(proseEl);
    });

    // 生成左侧实时 TOC + IntersectionObserver 滚动高亮
    const tocEl = body.querySelector("#reader-toc");
    const headings = Array.from(proseEl.querySelectorAll("h2, h3"));
    const tocBtns = new Map();
    headings.forEach((h, i) => {
      h.id = `hd_${i}`;
      const clone = h.cloneNode(true);
      clone.querySelectorAll(".katex-mathml").forEach((n) => n.remove());
      const btn = document.createElement("button");
      btn.className = `toc-link depth-${h.tagName === "H3" ? 3 : 2}`;
      btn.textContent = clone.textContent.replace(/\s+/g, " ").trim();
      btn.onclick = () => h.scrollIntoView({ behavior: "smooth", block: "start" });
      tocEl.appendChild(btn);
      tocBtns.set(h.id, btn);
    });

    if (headings.length && "IntersectionObserver" in window) {
      state.tocObserver = new IntersectionObserver(
        (entries) => {
          for (const ent of entries) {
            if (ent.isIntersecting) {
              tocEl.querySelectorAll(".toc-link.active").forEach((n) => n.classList.remove("active"));
              const activeBtn = tocBtns.get(ent.target.id);
              if (activeBtn) activeBtn.classList.add("active");
              break;
            }
          }
        },
        { rootMargin: "-76px 0px -70% 0px", threshold: 0 }
      );
      headings.forEach((h) => state.tocObserver.observe(h));
    }

    if (opts.sec) {
      const idx = Number(String(opts.sec).replace("sec_", "")) - 1;
      const h2s = proseEl.querySelectorAll("h2");
      if (h2s[idx]) setTimeout(() => h2s[idx].scrollIntoView({ behavior: "smooth", block: "start" }), 120);
    } else if (opts.jumpChap !== undefined) {
      setTimeout(() => scrollToChapterInProse(opts.jumpChap), 120);
    }
  }

  // ---- 2A-Visuals. Nano Banana 3 高清视觉一图流（一图通关知识海报） ----
  function openVisualLightbox(posters, idx) {
    const slides = posters.map((vp) => ({
      is_visual: true,
      title: vp.title,
      img_url: vp.img_url,
      text: `【核心速记要点】\n${vp.subtitle}\n\n【关联考点标签】\n${(vp.tags || []).map((t) => `#${t}`).join("  ")}\n\n提示：点击左侧图片或按 Z 键放大至 165% 细看公式与文字；使用 ← / → 切换本课另一张图谱。`,
    }));
    openLightbox(slides, idx);
  }

  function renderVisualPosters(container, course, opts = {}) {
    const posters = course.visual_posters || [];
    if (!posters.length) {
      container.innerHTML = `<div class="card" style="text-align:center;padding:42px"><p class="muted">本课程暂无独立视觉一图流海报。</p></div>`;
      return;
    }
    container.innerHTML = `
      <div class="cram-sheet-banner no-print" style="background:var(--accent-soft);border-color:color-mix(in srgb,var(--accent) 30%,transparent)">
        <div><strong>🎨 视觉一图通关海报（Nano Banana 3 定制）</strong>：点击任意海报打开高清灯箱并支持 165% 放大，考前 3 分钟扫图即记全科骨架</div>
        <div class="cram-quick-pills">
          ${getCoreExamCourses().map((c) => `
            <button class="pill ${c.id === course.id ? "active" : ""}" data-vis-cid="${c.id}">${escapeHtml(c.name.replace("毛泽东思想和中国特色社会主义理论体系概论", "毛概").replace("人工智能时代的环境工程创新", "AI环工"))}</button>
          `).join("")}
        </div>
      </div>
      <div class="visual-grid">
        ${posters.map((vp, idx) => `
          <article class="visual-card">
            <div class="visual-img-wrap" data-vidx="${idx}">
              <img src="${vp.img_url}" alt="${escapeHtml(vp.title)}" loading="eager" />
              <span class="visual-zoom-badge">🔍 点击全屏高清放大</span>
            </div>
            <div class="visual-meta">
              <div class="visual-title">${escapeHtml(vp.title)}</div>
              <div class="visual-sub">${escapeHtml(vp.subtitle)}</div>
              <div class="visual-tags">
                ${(vp.tags || []).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("")}
              </div>
            </div>
          </article>
        `).join("")}
      </div>
    `;
    container.querySelectorAll("[data-vis-cid]").forEach((b) => {
      b.onclick = () => navigate("reader", { courseId: b.dataset.visCid, readerTab: "visuals" });
    });
    container.querySelectorAll("[data-vidx]").forEach((el) => {
      el.onclick = () => openVisualLightbox(posters, Number(el.dataset.vidx));
    });
    if (opts.vid) {
      const idx = posters.findIndex((p) => p.id === opts.vid);
      if (idx >= 0) openVisualLightbox(posters, idx);
    }
  }

  // ---- 2B. 课件原图画廊（中文输入法无损搜索 + 渐进分页 + 精准多册定位） ----
  function renderGallery(container, course, opts = {}) {
    const chaps = course.gallery || [];
    const totalSlides = chaps.reduce((s, c) => s + c.docs.reduce((a, d) => a + d.page_count, 0), 0);
    const localOnlySlides = chaps.reduce((sum, ch) => sum + ch.docs.reduce((n, doc) => n + (doc.pages || []).filter((p) => p.local_only).length, 0), 0);
    if (totalSlides === 0) {
      container.innerHTML = `<div class="card" style="text-align:center;padding:48px 24px">
        <h3>本门课为无 PDF 国标 / 统编教材自建闭环</h3>
        <p class="muted">雨课堂全班接口已实测核验确认 0 原始课件；所有考点、定级表与计算模型均已深度整合进「两日通关精华」与「100 分模拟卷」。</p>
        <button class="btn-primary" style="margin-top:10px" id="btn-back-2day">返回两日通关精华</button>
      </div>`;
      container.querySelector("#btn-back-2day").onclick = () => navigate("reader", { courseId: course.id, readerTab: "two_day" });
      return;
    }

    if (opts.ch !== undefined) {
      state.galleryChapter = String(opts.ch);
      state.galleryQuery = "";
    }
    if (state.galleryChapter !== "all" && !chaps.some((c) => String(c.chapter_num) === String(state.galleryChapter))) {
      state.galleryChapter = "all";
    }
    state.galleryLimit = 120;

    // 控件栏只建一次，搜索时绝不销毁输入框（彻底保护中文拼音输入法！）
    container.innerHTML = `
      ${localOnlySlides ? `<div class="card" style="margin-bottom:12px;padding:12px 14px"><strong>原图边界说明</strong><p class="muted" style="margin:4px 0 0">本课程有 ${localOnlySlides} 页历史原图仅保留在本地工程，公网静态版不发起无效图片请求；OCR 文本与复习资料仍完整可读。</p></div>` : ""}
      <div class="gallery-controls">
        <select id="gal-ch-sel">
          <option value="all">全部章节（共 ${totalSlides} 页原图）</option>
          ${chaps.map((ch) => `<option value="${ch.chapter_num}" ${String(state.galleryChapter) === String(ch.chapter_num) ? "selected" : ""}>第 ${ch.chapter_num} 章 · ${escapeHtml(ch.chapter_title)} (${ch.docs.reduce((a, d) => a + d.page_count, 0)}页)</option>`).join("")}
        </select>
        <input type="text" id="gal-search" value="${escapeHtml(state.galleryQuery)}" placeholder="在本课 PPT 识别文本中筛选关键词..." style="min-width:260px;flex:1" />
        <span class="muted" id="gal-hit-count" style="font-size:12.5px"></span>
      </div>
      <div id="slide-grid-wrap"></div>
    `;

    const gridWrap = container.querySelector("#slide-grid-wrap");
    const hitSpan = container.querySelector("#gal-hit-count");

    const computeFilteredSlides = () => {
      const flat = [];
      const q = (state.galleryQuery || "").toLowerCase();
      for (const ch of chaps) {
        if (state.galleryChapter !== "all" && String(ch.chapter_num) !== String(state.galleryChapter)) continue;
        for (const d of ch.docs) {
          for (const p of d.pages) {
            if (q && !`${p.text} ${p.preview} p${p.index}`.toLowerCase().includes(q)) continue;
            flat.push({
              ...p,
              ch_num: ch.chapter_num,
              ch_title: ch.chapter_title,
              doc_label: d.label,
              pdf_name: d.pdf_name,
            });
          }
        }
      }
      return flat;
    };

    const paintGrid = () => {
      const flatSlides = computeFilteredSlides();
      state.gallerySlides = flatSlides;
      const shown = flatSlides.slice(0, state.galleryLimit);
      hitSpan.textContent = `命中 ${flatSlides.length} 页（当前显示 ${shown.length} 页）· 点击看高清大图 + OCR 对照`;

      if (!flatSlides.length) {
        gridWrap.innerHTML = `<div class="card" style="text-align:center;padding:40px"><p class="muted">未找到包含「${escapeHtml(state.galleryQuery)}」的幻灯片</p></div>`;
        return;
      }

      gridWrap.innerHTML = `
        <div class="slide-grid">
          ${shown.map((s, idx) => `
            <div class="slide-card" data-sidx="${idx}">
              ${s.local_only ? `<div class="slide-thumb" style="display:grid;place-items:center;text-align:center;padding:16px;color:var(--text-muted);background:var(--bg-soft)">本地原图未发布<br>点击查看 OCR 文本</div>` : `<img class="slide-thumb" loading="lazy" src="${s.img_url}" alt="第${s.ch_num}章 p${s.index}" />`}
              <div class="slide-meta">
                <div class="slide-pg">第${s.ch_num}章 · ${escapeHtml(s.doc_label)} · p${String(s.index).padStart(3, "0")}</div>
                <div class="slide-prev">${escapeHtml(s.preview || "（图像/公式页）")}</div>
              </div>
            </div>`).join("")}
        </div>
        ${shown.length < flatSlides.length ? `
          <div class="gallery-more-bar">
            <span class="muted">还有 ${flatSlides.length - shown.length} 页原图未展开</span>
            <button class="btn-secondary" id="btn-gal-more">+ 加载更多 120 页</button>
            <button class="btn-ghost" id="btn-gal-all">全部展开 (${flatSlides.length} 页)</button>
          </div>` : ""}
      `;

      gridWrap.querySelectorAll(".slide-card").forEach((card) => {
        card.onclick = () => openLightbox(flatSlides, Number(card.dataset.sidx));
      });
      gridWrap.querySelector("#btn-gal-more")?.addEventListener("click", () => {
        state.galleryLimit += 120;
        paintGrid();
      });
      gridWrap.querySelector("#btn-gal-all")?.addEventListener("click", () => {
        state.galleryLimit = flatSlides.length;
        paintGrid();
      });
    };

    paintGrid();

    container.querySelector("#gal-ch-sel").onchange = (e) => {
      state.galleryChapter = e.target.value;
      state.galleryLimit = 120;
      paintGrid();
    };
    const searchInput = container.querySelector("#gal-search");
    let composing = false;
    let searchTimer = null;
    const triggerFilter = () => {
      state.galleryQuery = searchInput.value.trim();
      state.galleryLimit = 120;
      paintGrid();
    };
    searchInput.addEventListener("compositionstart", () => { composing = true; });
    searchInput.addEventListener("compositionend", () => { composing = false; triggerFilter(); });
    searchInput.addEventListener("input", () => {
      if (composing) return;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(triggerFilter, 120);
    });

    // 若从 Spotlight 跳转，优先用精准 img_url 定位（避免多册同页码冲突）
    if (opts.img_url || opts.page) {
      const flatSlides = state.gallerySlides;
      let targetIdx = -1;
      if (opts.img_url) {
        targetIdx = flatSlides.findIndex((s) => s.img_url === opts.img_url);
      }
      if (targetIdx < 0 && opts.page) {
        targetIdx = flatSlides.findIndex((s) => Number(s.page || s.index) === Number(opts.page));
      }
      if (targetIdx >= 0) openLightbox(flatSlides, targetIdx);
    }
  }

  // ==================== 视图 3：FSRS 科学闪卡（动态间隔实时预览） ====================
  // FSRS-4.5（默认参数，目标保持率 90%）+ 考期约束：间隔不越过开考日，且考前至少再见一次
  const FSRS_W = [0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474, 0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755];
  const FSRS_DECAY = -0.5;
  const FSRS_FACTOR = 19 / 81;
  const FSRS_RETENTION = 0.9;
  const FSRS_NO_EXAM_CAP_DAYS = 7;
  const clampNum = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const fsrsRetrievability = (t, sVal) => Math.pow(1 + (FSRS_FACTOR * t) / sVal, FSRS_DECAY);
  const fsrsInterval = (sVal) => (sVal / FSRS_FACTOR) * (Math.pow(FSRS_RETENTION, 1 / FSRS_DECAY) - 1);
  const fsrsInitD = (g) => clampNum(FSRS_W[4] - (g - 3) * FSRS_W[5], 1, 10);

  function daysToExam(courseId) {
    const meta = (state.manifest?.courses || []).find((c) => c.id === courseId);
    if (!meta) return null;
    const exam = window.StudyDashboard.getExamInfo(meta, state.progress);
    const start = window.StudyDashboard.getExamTimestamp(
      exam, "exam_start", window.StudyDashboard.getPlanTimeZone(state.manifest),
    );
    if (typeof start !== "number") return null;
    const left = (start - Date.now()) / (24 * 3600 * 1000);
    return left > 0 ? left : null;
  }

  function formatReviewInterval(interval) {
    if (interval >= 1) return `${Math.round(interval)} 天`;
    const hours = interval * 24;
    if (hours >= 1) return `${Math.max(1, Math.round(hours))} 小时`;
    return `${Math.max(1, Math.round(hours * 60))} 分钟`;
  }

  function computeNextSchedule(prevRec, rating, courseId) {
    const dayMs = 24 * 3600 * 1000;
    const now = Date.now();
    const prev = prevRec || {};
    let sVal = prev.s;
    let dVal = prev.d;
    let last = prev.last;
    // 旧版（固定倍率）进度迁移：用旧间隔当稳定性
    if (!(sVal > 0) && prev.reps > 0) {
      sVal = Math.max(0.5, prev.interval || 0.5);
      dVal = fsrsInitD(3);
      last = (prev.dueAt || now) - (prev.interval || 0) * dayMs;
    }

    if (!(sVal > 0)) {
      sVal = FSRS_W[rating - 1];
      dVal = fsrsInitD(rating);
    } else {
      const elapsed = Math.max(0, (now - (last || now)) / dayMs);
      const r = fsrsRetrievability(elapsed, sVal);
      const nextD = FSRS_W[7] * fsrsInitD(3) + (1 - FSRS_W[7]) * (dVal - FSRS_W[6] * (rating - 3));
      if (rating === 1) {
        const forgetS = FSRS_W[11] * Math.pow(dVal, -FSRS_W[12]) * (Math.pow(sVal + 1, FSRS_W[13]) - 1) * Math.exp(FSRS_W[14] * (1 - r));
        sVal = Math.min(sVal, forgetS);
      } else {
        const bonus = rating === 2 ? FSRS_W[15] : rating === 4 ? FSRS_W[16] : 1;
        sVal = sVal * (1 + Math.exp(FSRS_W[8]) * (11 - dVal) * Math.pow(sVal, -FSRS_W[9]) * (Math.exp(FSRS_W[10] * (1 - r)) - 1) * bonus);
      }
      dVal = clampNum(nextD, 1, 10);
    }
    sVal = Math.max(0.1, sVal);

    let interval;
    let capped = "";
    if (rating === 1) {
      interval = 0;
    } else {
      interval = Math.max(1, Math.round(fsrsInterval(sVal)));
      const left = daysToExam(courseId);
      // 以真实开考时刻为硬边界：最长在剩余时间的中点再现，保证 dueAt 不越过开考。
      const cap = left === null ? FSRS_NO_EXAM_CAP_DAYS : Math.max(1 / 1440, left / 2);
      if (interval > cap) {
        interval = cap;
        capped = left === null ? "未设考期或已考，上限 7 天" : `距考 ${formatReviewInterval(left)}`;
      }
    }
    const label = rating === 1
      ? "稍后重现 + 记入错题"
      : `${formatReviewInterval(interval)}后再见${capped ? `（${capped}）` : ""}`;

    return {
      reps: rating === 1 ? 0 : (prev.reps || 0) + 1,
      lapses: (prev.lapses || 0) + (rating === 1 ? 1 : 0),
      interval,
      ease: prev.ease || 2.3,
      s: Math.round(sVal * 1000) / 1000,
      d: Math.round(dVal * 1000) / 1000,
      last: now,
      dueAt: now + interval * dayMs,
      lastRating: rating,
      label,
    };
  }

  async function buildFlashcardQueue(targetCardId = null) {
    let pool = [];
    if (state.fcScope === "all") {
      // 已考科目自动退出所有混刷；复合任务可在未考科目中进一步限定多科。
      const allowed = Array.isArray(state.fcCourseIds) ? new Set(state.fcCourseIds) : null;
      const metas = getActiveCoreCourses().filter((meta) => !allowed || allowed.has(meta.id));
      for (const meta of metas) {
        const c = await loadCourse(meta.id);
        pool.push(...(c.flashcards || []).map((f) => ({ ...f, courseId: c.id, courseName: c.name })));
      }
    } else {
      const c = await loadCourse(state.courseId);
      pool = (c.flashcards || []).map((f) => ({ ...f, courseId: c.id, courseName: c.name }));
    }

    if (state.fcKind !== "all") pool = pool.filter((x) => x.kind === state.fcKind);
    const now = Date.now();
    const examUrgency = (x) => daysToExam(x.courseId) ?? 9999;
    pool = pool.map((x, i) => ({ x, i, rec: state.progress.cards[x.id] })).sort((a, b) => {
      const aNew = !a.rec, bNew = !b.rec;
      if (state.fcQueueMode === "due" && aNew !== bNew) return aNew - bNew; // 到期旧卡先于新卡
      return examUrgency(a.x) - examUrgency(b.x)
        || Number(a.rec?.dueAt || 0) - Number(b.rec?.dueAt || 0)
        || (b.x.kind === "real") - (a.x.kind === "real")
        || (b.rec?.lapses || 0) - (a.rec?.lapses || 0)
        || a.i - b.i;
    }).map((v) => v.x);

    // 搜索直达先把目标卡置于限额选择之前，避免“找到了却被队列顺序跳过”。
    if (targetCardId) {
      const targetIndex = pool.findIndex((x) => x.id === targetCardId);
      if (targetIndex > 0) pool.unshift(pool.splice(targetIndex, 1)[0]);
    }

    if (state.fcQueueMode === "due") {
      let newRemaining = Math.max(0, getNewCardCap() - getTodayNewCardCount());
      pool = pool.filter((x) => {
        const rec = state.progress.cards[x.id];
        if (rec) return !rec.dueAt || rec.dueAt <= now;
        if (newRemaining > 0) { newRemaining--; return true; }
        return false;
      });
    } else if (state.fcQueueMode === "all") {
      // “全部顺序”是额外复习入口，不是绕过新卡限量的后门；旧卡仍可全部重刷。
      let newRemaining = Math.max(0, getNewCardCap() - getTodayNewCardCount());
      pool = pool.filter((x) => {
        if (state.progress.cards[x.id]) return true;
        if (newRemaining > 0) { newRemaining--; return true; }
        return false;
      });
    } else if (state.fcQueueMode === "weak") {
      pool = pool.filter((x) => {
        const rec = state.progress.cards[x.id];
        return rec && rec.lastRating && rec.lastRating <= 2;
      });
    }

    state.fcQueue = pool;
    state.fcIdx = 0;
    state.fcFlipped = false;
    if (targetCardId) {
      const idx = pool.findIndex((x) => x.id === targetCardId);
      if (idx >= 0) state.fcIdx = idx;
    }
  }

  async function renderFlashcards(root, opts = {}) {
    if (!opts.keepQueue) await buildFlashcardQueue(opts.card || null);

    const cur = state.fcQueue[state.fcIdx];
    const total = state.fcQueue.length;
    const activeMixedCount = state.fcScope === "all"
      ? getActiveCoreCourses().filter((c) => !state.fcCourseIds || state.fcCourseIds.includes(c.id)).length
      : 0;
    const capReached = getTodayNewCardCount() >= getNewCardCap();
    const pct = total ? Math.round((state.fcIdx * 100) / total) : 100;
    const prevRec = cur ? state.progress.cards[cur.id] : null;
    const p1 = computeNextSchedule(prevRec, 1, cur?.courseId).label;
    const p2 = computeNextSchedule(prevRec, 2, cur?.courseId).label;
    const p3 = computeNextSchedule(prevRec, 3, cur?.courseId).label;
    const p4 = computeNextSchedule(prevRec, 4, cur?.courseId).label;

    root.innerHTML = `
      <div class="fc-stage-wrap">
        <div class="fc-bar">
          <div class="toolbar-group">
            <button class="pill ${state.fcScope === "course" ? "active" : ""}" data-fcs="course">当前课程</button>
            <button class="pill ${state.fcScope === "all" ? "active" : ""}" data-fcs="all">${state.fcCourseIds ? `定向 ${activeMixedCount} 科` : `迎考 ${activeMixedCount} 科`}混刷</button>
            <span class="muted">|</span>
            <button class="pill ${state.fcKind === "all" ? "active" : ""}" data-fck="all">全部卡型</button>
            <button class="pill ${state.fcKind === "real" ? "active" : ""}" data-fck="real">📌 老师资料</button>
            <button class="pill ${state.fcKind === "formula" ? "active" : ""}" data-fck="formula">📐 公式铁律</button>
            <button class="pill ${state.fcKind === "selftest" ? "active" : ""}" data-fck="selftest">考前自测</button>
            <button class="pill ${state.fcKind === "trap" ? "active" : ""}" data-fck="trap">红黑避坑</button>
            <button class="pill ${state.fcKind === "term" ? "active" : ""}" data-fck="term">名词速对</button>
          </div>
          <div class="toolbar-group">
            <select id="fc-mode-sel" style="padding:5px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-elevated);font-size:12.5px">
              <option value="due" ${state.fcQueueMode === "due" ? "selected" : ""}>智能待复习队列</option>
              <option value="weak" ${state.fcQueueMode === "weak" ? "selected" : ""}>仅刷模糊/不会卡</option>
              <option value="all" ${state.fcQueueMode === "all" ? "selected" : ""}>全部顺序过一遍</option>
            </select>
          </div>
        </div>

        <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px">
          <div class="progress-bar" style="flex:1"><div class="progress-fill" style="width:${pct}%"></div></div>
          <span class="muted" style="font-size:12.5px;font-variant-numeric:tabular-nums">${total ? `${Math.min(state.fcIdx + 1, total)} / ${total}` : "0 / 0"}</span>
        </div>

        ${cur ? `
          <div class="fc-card" id="fc-card-box">
            <div>
              <div class="fc-card-top">
                <span><span class="tag">${escapeHtml(cur.courseName)}</span> · <span class="tag">${escapeHtml(cur.tag)}</span>${prevRec?.reps ? ` · <span class="muted">已复习 ${prevRec.reps} 轮</span>` : ""}</span>
                <span>快捷键：空格翻面 · 1~4 评分</span>
              </div>
              <div class="fc-front" id="fc-front">${mdToHtml(cur.front)}</div>
              ${state.fcFlipped ? `<div class="fc-back-wrap" id="fc-back">${mdToHtml(cur.back)}</div>` : ""}
              ${cur.source ? `<div class="fc-source muted" style="margin-top:10px;font-size:12px">出处（${escapeHtml(cur.source.trust || "?")} 级）：${escapeHtml(cur.source.title || "")}${cur.source.loc ? ` · ${escapeHtml(cur.source.loc)}` : ""}</div>` : ""}
            </div>
            <div class="fc-hint">${state.fcFlipped ? "根据刚才大脑提取的流畅度诚实打分，系统将动态安排下一次复习间隔" : "先闭眼在脑中完整回忆答案，再点击卡片或按 [Space] 揭晓"}</div>
          </div>

          ${state.fcFlipped ? `
            <div class="fc-ratings">
              <button class="rate-btn r1" data-rate="1"><div class="r-lbl">1 · 不会</div><div class="r-sub">${escapeHtml(p1)}</div></button>
              <button class="rate-btn r2" data-rate="2"><div class="r-lbl">2 · 模糊</div><div class="r-sub">${escapeHtml(p2)}</div></button>
              <button class="rate-btn r3" data-rate="3"><div class="r-lbl">3 · 掌握</div><div class="r-sub">${escapeHtml(p3)}</div></button>
              <button class="rate-btn r4" data-rate="4"><div class="r-lbl">4 · 秒杀</div><div class="r-sub">${escapeHtml(p4)}</div></button>
            </div>` : `
            <div style="text-align:center;margin-top:16px">
              <button class="btn-primary" id="btn-fc-flip" style="padding:11px 32px;font-size:15px">显示答案（Space）</button>
            </div>`}
        ` : `
          <div class="card" style="text-align:center;padding:54px 24px">
            <div style="font-size:38px;margin-bottom:8px">🎉</div>
            <h2 style="margin:0 0 8px">${state.fcScope === "all" && activeMixedCount === 0 ? "四考均已完成，迎考混刷已收束" : capReached && state.fcQueueMode !== "weak" ? "今日新卡额度已完成" : "当前队列已全部刷完！"}</h2>
            <p class="muted">${state.fcScope === "all" && activeMixedCount === 0 ? "已考科目不会重新混入迎考队列；仍可切换“当前课程”进行单科课后复盘。" : capReached && state.fcQueueMode !== "weak" ? `今天已学习 ${getTodayNewCardCount()} 张新卡。旧卡仍可重刷；请把剩余时间用于错题、模拟卷或主动回忆，明天再继续新卡。` : "到期旧卡与今日新卡均已完成。可以切换「全部顺序过一遍」进行额外复习，或前往模拟卷实战检验。"}</p>
            <div style="display:flex;justify-content:center;gap:10px;margin-top:16px">
              <button class="btn-primary" id="btn-fc-all">重刷全部卡片</button>
              <button class="btn-secondary" id="btn-fc-exam">📝 去做期末模拟卷</button>
            </div>
          </div>
        `}
      </div>
    `;

    root.querySelectorAll("[data-fcs]").forEach((b) => {
      b.onclick = () => { state.fcScope = b.dataset.fcs; state.fcCourseIds = null; renderFlashcards(root); };
    });
    root.querySelectorAll("[data-fck]").forEach((b) => {
      b.onclick = () => { state.fcKind = b.dataset.fck; renderFlashcards(root); };
    });
    root.querySelector("#fc-mode-sel").onchange = (e) => {
      state.fcQueueMode = e.target.value;
      renderFlashcards(root);
    };
    root.querySelector("#fc-card-box")?.addEventListener("click", () => {
      if (!state.fcFlipped) {
        state.fcFlipped = true;
        renderFlashcards(root, { keepQueue: true });
      }
    });
    root.querySelector("#btn-fc-flip")?.addEventListener("click", () => {
      state.fcFlipped = true;
      renderFlashcards(root, { keepQueue: true });
    });
    root.querySelectorAll("[data-rate]").forEach((b) => {
      b.onclick = () => rateCurrentCard(Number(b.dataset.rate), root);
    });
    root.querySelector("#btn-fc-all")?.addEventListener("click", () => {
      state.fcQueueMode = "all";
      renderFlashcards(root);
    });
    root.querySelector("#btn-fc-exam")?.addEventListener("click", () => navigate("exam"));

    await enhanceRichContent(root.querySelector("#fc-card-box"));
  }

  function rateCurrentCard(rating, root) {
    const cur = state.fcQueue[state.fcIdx];
    if (!cur) return;
    const previous = state.progress.cards[cur.id];
    if (!previous && getTodayNewCardCount() >= getNewCardCap()) {
      // 写入层再次设防，覆盖快捷键、旧队列、重复点击与跨日边界。
      toast(`今日 ${getNewCardCap()} 张新卡额度已完成；请重刷旧卡或明天继续。`);
      return;
    }
    const sched = computeNextSchedule(previous, rating, cur.courseId);
    if (!previous) {
      if (!state.progress.newCardsByDate) state.progress.newCardsByDate = {};
      const key = todayKey();
      state.progress.newCardsByDate[key] = Number(state.progress.newCardsByDate[key] || 0) + 1;
    }

    if (rating === 1) {
      const reinsertAt = Math.min(state.fcQueue.length, state.fcIdx + 4);
      state.fcQueue.splice(reinsertAt, 0, cur);
      addToWrongBook({
        id: cur.id,
        courseId: cur.courseId,
        courseName: cur.courseName,
        source: "闪卡",
        title: `${cur.tag} · ${cur.front.slice(0, 46)}`,
        stem: cur.front,
        answer_md: cur.back,
        explanation_md: "",
      });
    }

    state.progress.cards[cur.id] = {
      reps: sched.reps,
      lapses: sched.lapses,
      interval: sched.interval,
      ease: sched.ease,
      s: sched.s,
      d: sched.d,
      last: sched.last,
      dueAt: sched.dueAt,
      lastRating: sched.lastRating,
    };
    saveProgress();

    state.fcIdx += 1;
    state.fcFlipped = false;
    renderFlashcards(root, { keepQueue: true });
  }

  // ==================== 视图 4：刷题、压轴专训与 120 分钟模考引擎 ====================
  async function renderExam(root, opts = {}) {
    const course = await loadCourse(state.courseId);
    const hasQuiz = (course.quiz_bank || []).length > 0;
    const hasDrill = !!(course.drill_pack && (course.drill_pack.sections || []).some((s) => (s.questions || []).length > 0));
    const hasMock = !!course.mock_exam;

    if (state.examMode === "quiz_bank" && !hasQuiz) state.examMode = hasDrill ? "drill" : "mock_timed";
    if (state.examMode === "drill" && !hasDrill) state.examMode = hasMock ? "mock_timed" : "quiz_bank";
    if (!hasMock && !hasQuiz && !hasDrill) {
      root.innerHTML = `<div class="card" style="text-align:center;padding:48px">
        <h3>该历史课程暂无交互题库或模拟卷</h3>
        <p class="muted">请从左侧切换到任意 2026 秋核心迎考课程开始压轴专训或 100 分全真模考。</p>
      </div>`;
      return;
    }

    const noExamBanner = !course.is_core_exam && course.semester === state.manifest.default_semester ? `
      <div class="no-exam-banner no-print">
        <span>📦 <strong>资料归藏模式</strong>：${escapeHtml(course.exam_note || "本课不纳入本轮四考，以下题库仅保留作知识检验参考。")}</span>
      </div>` : "";

    root.innerHTML = opts.embedded ? `<div id="exam-stage"></div>` : `
      ${noExamBanner}
      <div class="exam-top-bar">
        <div><h1 style="margin:0;font-size:20px;font-weight:800">${escapeHtml(course.name)} · 习题</h1>
          <div class="muted" style="font-size:12.5px;margin-top:2px">本源题与训练题分开标识；答案性质和适用边界随题展示</div></div>
        <div class="toolbar-group">
          ${hasQuiz ? `<button class="pill ${state.examMode === "quiz_bank" ? "active" : ""}" data-emode="quiz_bank">${course.id === "eia" ? "教材课后题" : "教师随堂题"} ${course.quiz_bank.length}</button>` : ""}
          ${hasDrill ? `<button class="pill ${state.examMode === "drill" ? "active" : ""}" data-emode="drill">专项训练 (${course.drill_pack.question_count})</button>` : ""}
          ${hasMock ? `<button class="pill ${state.examMode === "mock_timed" ? "active" : ""}" data-emode="mock_timed">限时训练</button>` : ""}
          ${hasMock ? `<button class="pill ${state.examMode === "mock_practice" ? "active" : ""}" data-emode="mock_practice">训练卷逐题作答</button>` : ""}
        </div>
      </div>
      <div id="exam-stage"></div>`;

    root.querySelectorAll("[data-emode]").forEach((b) => {
      b.onclick = () => {
        if (state.examActive?.timerId) clearInterval(state.examActive.timerId);
        state.examMode = b.dataset.emode;
        state.examActive = null;
        syncUrlHash();
        renderExam(root);
      };
    });

    const stage = root.querySelector("#exam-stage");
    if (state.examMode === "quiz_bank") {
      await renderQuizBank(stage, course, opts);
    } else if (state.examMode === "drill") {
      await renderDrillPack(stage, course, opts);
    } else {
      await renderMockExam(stage, course, opts);
    }
  }

  // ---- 4Z. V5 压轴拉分高阶专训（每科 10 题 50 分 · 客观严判 + 填空自评 + 交互式采分点清单） ----
  function flattenDrillQuestions(drillPack) {
    const out = [];
    for (const sec of drillPack?.sections || []) {
      for (const q of sec.questions || []) out.push(q);
    }
    return out;
  }

  function calcDrillTotalEarned(drillPack) {
    let earned = 0;
    let doneCount = 0;
    for (const q of flattenDrillQuestions(drillPack)) {
      const rec = state.progress.drillProgress?.[q.id];
      if (!rec) continue;
      if ((q.kind === "single" || q.kind === "multi") && (q.options || []).length > 0) {
        if (rec.revealed && typeof rec.objScore === "number") {
          earned += rec.objScore;
          doneCount += 1;
        }
      } else {
        const rubs = q.rubric_points || [];
        if (rubs.length) {
          const checked = rec.checkedRubrics || {};
          let sub = 0;
          let anyTick = false;
          rubs.forEach((r, idx) => {
            if (checked[idx]) { sub += Number(r.points || 0); anyTick = true; }
          });
          if (anyTick || rec.revealed) {
            earned += Math.min(Number(q.points || 0), sub);
            doneCount += 1;
          }
        } else if (typeof rec.selfScore === "number") {
          earned += Math.min(Number(q.points || 0), rec.selfScore);
          doneCount += 1;
        }
      }
    }
    return { earned: Math.round(earned * 10) / 10, doneCount };
  }

  function renderSingleDrillCardHtml(q) {
    const rec = state.progress.drillProgress?.[q.id] || { picked: [], revealed: false, checkedRubrics: {}, objScore: null, selfScore: null };
    const isObj = (q.kind === "single" || q.kind === "multi") && (q.options || []).length > 0;
    const isMulti = q.kind === "multi";
    const kindLbl = q.kind_label || { single: "高阶单选", multi: "严判多选", blank: "硬核填空", subjective: "压轴计算/大题" }[q.kind] || "压轴专训";
    const ruleBadge = isMulti
      ? (q.multi_partial_credit
        ? `<span class="exam-rule-badge partial">多选：少选得半分 · 错选 0 分</span>`
        : `<span class="exam-rule-badge strict">多选：全选得分 · 少选/错选 0 分</span>`)
      : "";

    let bodyHtml = "";
    if (isObj) {
      const picked = rec.picked || [];
      const res = rec.revealed ? gradeObjective(q, picked) : null;
      bodyHtml = `
        <div class="opt-list">
          ${q.options.map((opt) => {
            const sel = picked.includes(opt.key);
            let cls = sel ? "selected" : "";
            if (rec.revealed) {
              if ((q.answer_keys || []).includes(opt.key)) {
                cls = sel ? "opt-correct selected" : "opt-correct opt-missed";
              } else if (sel) {
                cls = "opt-wrong selected";
              }
            }
            return `
              <button class="opt-btn ${cls}" data-dqid="${q.id}" data-dkey="${opt.key}" data-dmulti="${isMulti ? "1" : "0"}">
                <span class="opt-key">${opt.key}</span>
                <span>${mdToHtml(opt.text)}</span>
              </button>`;
          }).join("")}
        </div>
        <div class="q-footer-bar">
          ${!rec.revealed
            ? `<button class="btn-primary" data-dcheck="${q.id}">核对答案与解析</button>`
            : `<button class="btn-ghost" data-dretry="${q.id}">↺ 重做本题</button>`}
          <button class="btn-ghost" data-dwb="${q.id}">+ 加入错题本</button>
        </div>
        ${rec.revealed && res ? `
          <div class="ans-reveal ${res.status === "right" ? "is-right" : (res.status === "partial" ? "is-partial" : "is-wrong")}">
            <strong>${res.status === "right" ? `✅ 完全正确（+${res.score} 分）` : (res.status === "partial" ? `⚡ 少选得半分（+${res.score} / ${q.points} 分）` : `❌ 本题得 0 分（正确答案：${(q.answer_keys || []).join("")}）`)}</strong>
            <div style="margin-top:6px">${mdToHtml(q.explanation_md || q.answer_md || "")}</div>
          </div>` : ""}
      `;
    } else {
      const rubs = q.rubric_points || [];
      const checked = rec.checkedRubrics || {};
      const subEarned = rubs.length
        ? Math.min(Number(q.points || 0), rubs.reduce((acc, r, i) => acc + (checked[i] ? Number(r.points || 0) : 0), 0))
        : (typeof rec.selfScore === "number" ? rec.selfScore : null);
      const pts = Number(q.points || 0);
      const mainAnsMd = q.answer_md || q.explanation_md || "";
      const extraExpMd = (q.explanation_md && q.explanation_md !== mainAnsMd) ? q.explanation_md : "";
      bodyHtml = `
        <textarea class="answer-input drill-draft-area" rows="${rubs.length ? 3 : 2}" data-ddraft="${q.id}" placeholder="${rubs.length ? "先独立写下关键公式、计算步骤或采分要点（自动保存），再点击下方核对标准推导..." : "在此填入答案草稿（自动保存），再核对解析..."}">${escapeHtml(rec.draft || "")}</textarea>
        <div class="q-footer-bar">
          <button class="btn-primary" data-dreveal="${q.id}">${rec.revealed ? "收起标准答案与采分点" : (rubs.length ? "📖 核对标准推导与采分点" : "📖 核对参考答案与解析")}</button>
          <button class="btn-ghost" data-dwb="${q.id}">+ 加入错题本</button>
        </div>
        ${rec.revealed ? `
          ${rubs.length ? `
            <div class="drill-rubric-box">
              <div class="drill-rubric-head">
                <span>✅ 阅卷采分点逐条勾选自评（勾中即计分）</span>
                <span data-drub-sub="${q.id}">本题踩中 ${subEarned} / ${pts} 分</span>
              </div>
              ${rubs.map((r, i) => `
                <label class="rubric-item ${checked[i] ? "hit" : ""}">
                  <input type="checkbox" data-drub-qid="${q.id}" data-drub-idx="${i}" ${checked[i] ? "checked" : ""} />
                  <span class="rubric-pts">+${r.points} 分</span>
                  <span>${mdToHtml(r.text)}</span>
                </label>`).join("")}
            </div>` : `
            <div class="drill-rubric-box">
              <div class="drill-rubric-head">
                <span>✅ 填空自评计分</span>
                <div style="display:flex;gap:6px;flex-wrap:wrap">
                  <button class="pill ${subEarned === pts ? "active" : ""}" data-dself-qid="${q.id}" data-dself-val="${pts}">全对 (+${pts}分)</button>
                  ${pts >= 2 ? `<button class="pill ${subEarned === pts / 2 ? "active" : ""}" data-dself-qid="${q.id}" data-dself-val="${pts / 2}">对一半 (+${pts / 2}分)</button>` : ""}
                  <button class="pill ${subEarned === 0 ? "active" : ""}" data-dself-qid="${q.id}" data-dself-val="0">未答对 (0分)</button>
                </div>
              </div>
            </div>`}
          <div class="ans-reveal" style="margin-top:10px">
            <strong>📐 参考答案与标准分步推导</strong>
            <div style="margin-top:6px">${mdToHtml(mainAnsMd)}</div>
            ${extraExpMd ? `<div style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--border)"><strong>💡 防踩坑解析：</strong>${mdToHtml(extraExpMd)}</div>` : ""}
          </div>` : ""}
      `;
    }

    return `
      <div class="q-card" id="dq_${q.id}" data-drill-card="${q.id}">
        <div class="q-card-head">
          <span><span class="tag P0">第 ${q.num} 题</span> · <span class="tag">${escapeHtml(kindLbl)}</span> · ${q.points} 分 ${ruleBadge}</span>
        </div>
        <div class="q-stem">${mdToHtml(q.stem)}</div>
        ${bodyHtml}
      </div>
    `;
  }

  async function renderDrillPack(stage, course, opts = {}) {
    const pack = course.drill_pack;
    const allQs = flattenDrillQuestions(pack);
    if (!pack || !allQs.length) {
      stage.innerHTML = `<div class="card" style="text-align:center;padding:42px"><p class="muted">本课程暂无压轴专训包。</p></div>`;
      return;
    }
    if (!state.progress.drillProgress) state.progress.drillProgress = {};

    const summary = calcDrillTotalEarned(pack);
    stage.innerHTML = `
      <div class="drill-header-card">
        <div>
          <div style="font-weight:800;font-size:16px">🏆 ${escapeHtml(pack.title || `${course.name} · 压轴拉分专训`)}</div>
          <div class="muted" style="font-size:12.5px;margin-top:3px">共 ${pack.question_count} 题 · 满分 ${pack.total_score} 分 · 与 100 分模拟卷零重复 · 专攻高压多选、计算推导与阅卷采分点</div>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <span class="drill-score-pill" id="drill-score-pill">当前自评 ${summary.earned} / ${pack.total_score} 分（${summary.doneCount}/${pack.question_count} 题）</span>
          <button class="btn-ghost" id="btn-reset-drill">↺ 重置本科专训</button>
        </div>
      </div>
      <div id="drill-list">
        ${(pack.sections || []).map((sec) => `
          <div class="section-head" style="margin-top:18px">
            <h2 style="font-size:15.5px">${escapeHtml(sec.title)}</h2>
            <span>共 ${(sec.questions || []).length} 题 · ${sec.total_points} 分</span>
          </div>
          ${(sec.questions || []).map((q) => renderSingleDrillCardHtml(q)).join("")}
        `).join("")}
      </div>
    `;

    const qMap = new Map(allQs.map((q) => [q.id, q]));
    const updateHeaderPill = () => {
      const s = calcDrillTotalEarned(pack);
      const pill = stage.querySelector("#drill-score-pill");
      if (pill) pill.textContent = `当前自评 ${s.earned} / ${pack.total_score} 分（${s.doneCount}/${pack.question_count} 题）`;
    };

    const reRenderOneDrillCard = async (qid) => {
      const q = qMap.get(qid);
      const card = stage.querySelector(`#dq_${CSS.escape(qid)}`);
      if (!q || !card) return;
      const tmp = document.createElement("div");
      tmp.innerHTML = renderSingleDrillCardHtml(q).trim();
      const fresh = tmp.firstElementChild;
      card.replaceWith(fresh);
      await enhanceRichContent(fresh);
      updateHeaderPill();
    };

    const drillList = stage.querySelector("#drill-list");
    drillList.addEventListener("click", async (e) => {
      const optBtn = e.target.closest("[data-dqid]");
      if (optBtn) {
        const qid = optBtn.dataset.dqid;
        const key = optBtn.dataset.dkey;
        const isMulti = optBtn.dataset.dmulti === "1";
        const rec = state.progress.drillProgress[qid] || { picked: [], revealed: false, checkedRubrics: {}, objScore: null, selfScore: null };
        if (rec.revealed) return;
        let picked = [...(rec.picked || [])];
        if (isMulti) {
          picked = picked.includes(key) ? picked.filter((x) => x !== key) : [...picked, key].sort();
        } else {
          picked = [key];
        }
        state.progress.drillProgress[qid] = { ...rec, picked };
        saveProgress();
        const card = optBtn.closest("[data-drill-card]");
        card?.querySelectorAll("[data-dqid]").forEach((b) => {
          b.classList.toggle("selected", picked.includes(b.dataset.dkey));
        });
        return;
      }

      const checkBtn = e.target.closest("[data-dcheck]");
      if (checkBtn) {
        const qid = checkBtn.dataset.dcheck;
        const q = qMap.get(qid);
        const rec = state.progress.drillProgress[qid] || { picked: [], revealed: false, checkedRubrics: {}, objScore: null, selfScore: null };
        if (!(rec.picked || []).length) { toast("请先选择选项"); return; }
        const res = gradeObjective(q, rec.picked);
        state.progress.drillProgress[qid] = { ...rec, revealed: true, objScore: res.score };
        if (res.status !== "right") {
          addToWrongBook({
            id: `drill_${qid}`,
            courseId: course.id,
            courseName: course.name,
            source: "压轴专训",
            title: `专训第 ${q.num} 题 · ${q.stem.replace(/\*\*/g, "").slice(0, 38)}`,
            stem: q.stem + (q.options?.length ? "\n\n" + q.options.map((o) => `- ${o.key}. ${o.text}`).join("\n") : ""),
            answer_md: `正确答案：**${(q.answer_keys || []).join("")}**`,
            explanation_md: q.explanation_md || q.answer_md || "",
          });
        }
        saveProgress();
        await reRenderOneDrillCard(qid);
        return;
      }

      const retryBtn = e.target.closest("[data-dretry]");
      if (retryBtn) {
        const qid = retryBtn.dataset.dretry;
        state.progress.drillProgress[qid] = { picked: [], revealed: false, checkedRubrics: {}, objScore: null, selfScore: null };
        saveProgress();
        await reRenderOneDrillCard(qid);
        return;
      }

      const revBtn = e.target.closest("[data-dreveal]");
      if (revBtn) {
        const qid = revBtn.dataset.dreveal;
        const rec = state.progress.drillProgress[qid] || { picked: [], revealed: false, checkedRubrics: {}, objScore: null, selfScore: null };
        state.progress.drillProgress[qid] = { ...rec, revealed: !rec.revealed };
        saveProgress();
        await reRenderOneDrillCard(qid);
        return;
      }

      const selfBtn = e.target.closest("[data-dself-qid]");
      if (selfBtn) {
        const qid = selfBtn.dataset.dselfQid;
        const val = Number(selfBtn.dataset.dselfVal);
        const rec = state.progress.drillProgress[qid] || { picked: [], revealed: true, checkedRubrics: {}, objScore: null, selfScore: null };
        state.progress.drillProgress[qid] = { ...rec, selfScore: val };
        saveProgress();
        await reRenderOneDrillCard(qid);
        return;
      }

      const wbBtn = e.target.closest("[data-dwb]");
      if (wbBtn) {
        const q = qMap.get(wbBtn.dataset.dwb);
        if (q) {
          addToWrongBook({
            id: `drill_${q.id}`,
            courseId: course.id,
            courseName: course.name,
            source: "压轴专训",
            title: `专训第 ${q.num} 题 · ${q.stem.replace(/\*\*/g, "").slice(0, 38)}`,
            stem: q.stem + (q.options?.length ? "\n\n" + q.options.map((o) => `- ${o.key}. ${o.text}`).join("\n") : ""),
            answer_md: q.answer_md || `正确答案：**${(q.answer_keys || []).join("")}**`,
            explanation_md: q.explanation_md || "",
          });
          toast("已加入全科错题本！");
        }
      }
    });

    drillList.addEventListener("input", (e) => {
      const ta = e.target.closest("[data-ddraft]");
      if (!ta) return;
      const qid = ta.dataset.ddraft;
      const rec = state.progress.drillProgress[qid] || { picked: [], revealed: false, checkedRubrics: {}, objScore: null, selfScore: null, draft: "" };
      state.progress.drillProgress[qid] = { ...rec, draft: ta.value };
      saveProgress();
    });

    drillList.addEventListener("change", (e) => {
      const cb = e.target.closest("[data-drub-qid]");
      if (!cb) return;
      const qid = cb.dataset.drubQid;
      const ridx = Number(cb.dataset.drubIdx);
      const q = qMap.get(qid);
      const rec = state.progress.drillProgress[qid] || { picked: [], revealed: true, checkedRubrics: {}, objScore: null, selfScore: null };
      const nextRubs = { ...(rec.checkedRubrics || {}) };
      if (cb.checked) nextRubs[ridx] = true;
      else delete nextRubs[ridx];
      state.progress.drillProgress[qid] = { ...rec, checkedRubrics: nextRubs };
      saveProgress();

      cb.closest(".rubric-item")?.classList.toggle("hit", cb.checked);
      const subEarned = Math.min(
        Number(q.points || 0),
        (q.rubric_points || []).reduce((acc, r, i) => acc + (nextRubs[i] ? Number(r.points || 0) : 0), 0)
      );
      const subEl = stage.querySelector(`[data-drub-sub="${CSS.escape(qid)}"]`);
      if (subEl) subEl.textContent = `本题踩中 ${subEarned} / ${q.points} 分`;
      updateHeaderPill();
    });

    stage.querySelector("#btn-reset-drill")?.addEventListener("click", () => {
      for (const q of allQs) {
        delete state.progress.drillProgress[q.id];
      }
      saveProgress();
      renderDrillPack(stage, course);
      toast("已重置本科压轴专训进度");
    });

    await enhanceRichContent(drillList);
    if (opts.qid) {
      stage.querySelector(`#dq_${CSS.escape(opts.qid)}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  // ---- 4A. 39 道雨课堂官方原题刷题器（持久化 + 增量更新） ----
  function renderSingleQuizCardHtml(q) {
    const picked = state.progress.quizAnswers[q.id] || [];
    const status = state.progress.quizChecked[q.id];
    const draft = state.progress.quizDrafts[q.id] || "";
    const noPublishedAnswer = q.answer_status === "textbook_question_no_published_answer";
    const isObj = !noPublishedAnswer && q.options && q.options.length > 0 && q.answer_keys && q.answer_keys.length > 0;
    const kindLabel = noPublishedAnswer && q.kind === "multi" ? "不定项" : { single: "单选", multi: "多选", judge: "判断", blank: "填空", subjective: "主观/问答", poll: "调研" }[q.kind] || q.kind;
    const sourceLabel = q.source_type === "curated_textbook_practice" ? "教材证据" : q.source_type === "textbook_exercise" ? "回教材" : "回本源课件";
    return `
      <div class="q-card" id="q_${q.id}" data-quiz-card="${q.id}">
        <div class="q-card-head">
          <span><span class="tag">${escapeHtml(q.code)}</span> · <span class="tag">${kindLabel}</span> · ${escapeHtml(q.chapter)}</span>
          <span>${escapeHtml(q.header)}</span>
        </div>
        ${q.source_evidence?.pdf_page ? (q.source_evidence.source_access === "evidence" && q.source_evidence.review_point ? `<button class="btn-ghost quiz-source-link" data-qreview="${escapeHtml(q.source_evidence.review_point)}">↗ ${sourceLabel} p.${q.source_evidence.pdf_page} · 对应复习点</button>` : `<button class="btn-ghost quiz-source-link" data-qsource="${escapeHtml(q.id)}" data-page="${q.source_evidence.pdf_page}" data-doc="${escapeHtml(q.source_evidence.doc_key || q.source_evidence.pdf_name || q.source_evidence.rel_dir || "")}">↗ ${sourceLabel} p.${q.source_evidence.pdf_page}</button>`) : ""}
        <div class="q-stem">${mdToHtml(q.stem)}</div>
        ${q.options.length ? `
          <div class="opt-list">
            ${q.options.map((op) => {
              const sel = picked.includes(op.key);
              let cls = sel ? "selected" : "";
              if (status && isObj) {
                if (q.answer_keys.includes(op.key)) cls = sel ? "opt-correct selected" : "opt-correct opt-missed";
                else if (sel) cls = "opt-wrong selected";
              }
              return `
                <button class="opt-btn ${cls}" data-qid="${q.id}" data-okey="${op.key}" data-multi="${q.kind === "multi" ? "1" : "0"}">
                  <span class="opt-key">${op.key}</span>
                  <span>${mdToHtml(op.text)}</span>
                </button>`;
            }).join("")}
          </div>` : `
          <textarea class="answer-input" rows="3" data-qdraft="${q.id}" placeholder="先在脑中或此处列出作答要点（自动保存），再点击下方核对参考答案与解析...">${escapeHtml(draft)}</textarea>`}
        <div style="margin-top:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <button class="btn-primary" data-qcheck="${q.id}">${status ? (noPublishedAnswer ? "已查看核对说明" : "已核对") : (isObj ? "提交判分" : noPublishedAnswer ? "查看回教材核对说明" : "查看参考答案与解析")}</button>
          ${noPublishedAnswer ? `<button class="btn-ghost" data-qmark="${q.id}">+ 标记待重练</button>` : ""}
          ${status === "right" ? `<span class="tag P2">✓ 回答正确</span>` : ""}
          ${status === "wrong" ? `<span class="tag P0">✗ 已自动收入错题本</span>` : ""}
          ${status ? `<button class="btn-ghost" data-qretry="${q.id}">↺ 重做此题</button>` : ""}
        </div>
        ${status ? `<div class="ans-reveal ${status === "wrong" ? "is-wrong" : status === "right" ? "is-right" : ""}">${mdToHtml(q.explanation_md)}</div>` : ""}
      </div>`;
  }

  async function renderQuizBank(stage, course, opts = {}) {
    const all = course.quiz_bank || [];
    const noAnswerBank = all.length > 0 && all.every((q) => q.answer_status === "textbook_question_no_published_answer");
    const chaps = [...new Set(all.map((x) => x.chapter))];
    let list = state.quizChapter === "all" ? all : all.filter((x) => x.chapter === state.quizChapter);
    if (state.quizFilter === "todo") list = list.filter((x) => !state.progress.quizChecked[x.id]);
    else if (state.quizFilter === "wrong") list = list.filter((x) => state.progress.quizChecked[x.id] === "wrong" || state.progress.wrongBook?.[x.id]);

    const updateQuizHeaderStats = () => {
      const checkedCnt = all.filter((q) => state.progress.quizChecked[q.id]).length;
      const rightCnt = all.filter((q) => state.progress.quizChecked[q.id] === "right").length;
      const wrongCnt = all.filter((q) => state.progress.quizChecked[q.id] === "wrong").length;
      const el = stage.querySelector("#quiz-stats-summary");
      if (el) el.innerHTML = noAnswerBank
        ? `已记录 <strong>${checkedCnt}/${all.length}</strong> · 教材未附答案，不自动判分 · 待重练 <strong>${all.filter((q) => state.progress.wrongBook?.[q.id]).length}</strong>`
        : `已刷 <strong>${checkedCnt}/${all.length}</strong> · 客观答对 <strong>${rightCnt}</strong> · 错题 <strong style="color:${wrongCnt ? "var(--danger)" : "inherit"}">${wrongCnt}</strong>`;
    };

    stage.innerHTML = `
      <div class="card quiz-filter-card" style="margin-bottom:16px;display:flex;flex-direction:column;gap:10px">
        <div class="quiz-filter-primary" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between">
          <div class="toolbar-group quiz-chapter-filter">
            <button class="pill ${state.quizChapter === "all" ? "active" : ""}" data-qch="all">全部章节 (${all.length})</button>
            ${chaps.map((ch) => `<button class="pill ${state.quizChapter === ch ? "active" : ""}" data-qch="${escapeHtml(ch)}">${escapeHtml(ch.split("·")[0].trim())}</button>`).join("")}
          </div>
          <div class="toolbar-group quiz-stats-group">
            <span class="muted" id="quiz-stats-summary" style="font-size:13px"></span>
            <button class="btn-ghost" id="btn-reset-quiz" title="清空本题集作答记录">↺ ${noAnswerBank ? "重置教材练习" : course.id === "eia" ? "重置练习" : "重置随堂"}</button>
          </div>
        </div>
        <div class="toolbar-group">
          <button class="pill ${state.quizFilter === "all" ? "active" : ""}" data-qf="all">全部题目</button>
          <button class="pill ${state.quizFilter === "todo" ? "active" : ""}" data-qf="todo">仅看未刷</button>
          <button class="pill ${state.quizFilter === "wrong" ? "active" : ""}" data-qf="wrong">${noAnswerBank ? "仅看待重练" : "仅看错题"}</button>
        </div>
      </div>
      <div id="quiz-list">
        ${list.length ? list.map((q) => renderSingleQuizCardHtml(q)).join("") : `<div class="card" style="text-align:center;padding:42px"><p class="muted">当前筛选下暂无题目，太棒了！</p></div>`}
      </div>
    `;
    updateQuizHeaderStats();

    const bindQuizCard = (cardEl, q) => {
      cardEl.querySelector("[data-qsource]")?.addEventListener("click", (e) => {
        const b = e.currentTarget;
        navigate("source", { courseId: course.id, sourcePage: Number(b.dataset.page), sourceDoc: b.dataset.doc || "all", sourceChapter: "all" });
      });
      cardEl.querySelector("[data-qreview]")?.addEventListener("click", (e) => {
        navigate("review", { courseId: course.id, point: e.currentTarget.dataset.qreview, reviewMode: "points", reviewFilter: "all" });
      });
      cardEl.querySelectorAll(".opt-btn").forEach((b) => {
        b.onclick = () => {
          if (state.progress.quizChecked[q.id]) return;
          const key = b.dataset.okey;
          const isMulti = b.dataset.multi === "1";
          const cur = new Set(state.progress.quizAnswers[q.id] || []);
          if (isMulti) {
            if (cur.has(key)) cur.delete(key); else cur.add(key);
          } else {
            cur.clear(); cur.add(key);
          }
          state.progress.quizAnswers[q.id] = [...cur].sort();
          saveProgress();
          // 仅局部更新选中样式，零重排！
          cardEl.querySelectorAll(".opt-btn").forEach((btn) => {
            btn.classList.toggle("selected", cur.has(btn.dataset.okey));
          });
        };
      });

      cardEl.querySelector("[data-qdraft]")?.addEventListener("input", (e) => {
        state.progress.quizDrafts[q.id] = e.target.value;
        saveProgress();
      });

      cardEl.querySelector("[data-qmark]")?.addEventListener("click", () => {
        addToWrongBook({
          id: q.id, courseId: course.id, courseName: course.name,
          source: "教材课后练习·自行标记",
          title: `${q.code} · ${q.stem.slice(0, 42)}`,
          stem: q.stem + "\n\n" + (q.options || []).map((o) => `- ${o.key}. ${o.text}`).join("\n"),
          answer_md: "教材此处未附答案；回本源页与正文核对。",
          explanation_md: q.explanation_md,
          source_evidence: q.source_evidence,
        });
        toast("已加入错题回练；不判对错");
        updateQuizHeaderStats();
      });

      cardEl.querySelector("[data-qcheck]")?.addEventListener("click", async () => {
        const isObj = q.answer_status !== "textbook_question_no_published_answer" && q.options.length > 0 && q.answer_keys.length > 0;
        if (isObj) {
          const picked = (state.progress.quizAnswers[q.id] || []).slice().sort().join("");
          const truth = q.answer_keys.slice().sort().join("");
          const ok = picked === truth;
          state.progress.quizChecked[q.id] = ok ? "right" : "wrong";
          if (!ok) {
            addToWrongBook({
              id: q.id,
              courseId: course.id,
              courseName: course.name,
              source: q.source_type === "curated_textbook_practice" ? "教材校订补充练习" : "雨课堂随堂原题",
              title: `${q.source_type === "curated_textbook_practice" ? "巩固" : "随堂"} ${q.code} · ${q.stem.slice(0, 42)}`,
              stem: q.stem + "\n\n" + q.options.map((o) => `- ${o.key}. ${o.text}`).join("\n"),
              answer_md: `课件/校订参考答案：**${truth}**（答案性质以本题说明为准）`,
              explanation_md: q.explanation_md,
              source_evidence: q.source_evidence,
            });
          }
        } else {
          state.progress.quizChecked[q.id] = "viewed";
        }
        saveProgress();
        await replaceQuizCard(cardEl, q);
        updateQuizHeaderStats();
      });

      cardEl.querySelector("[data-qretry]")?.addEventListener("click", async () => {
        delete state.progress.quizChecked[q.id];
        delete state.progress.quizAnswers[q.id];
        saveProgress();
        await replaceQuizCard(cardEl, q);
        updateQuizHeaderStats();
      });
    };

    const replaceQuizCard = async (oldCard, q) => {
      const tmp = document.createElement("div");
      tmp.innerHTML = renderSingleQuizCardHtml(q);
      const nextCard = tmp.firstElementChild;
      oldCard.replaceWith(nextCard);
      bindQuizCard(nextCard, q);
      await enhanceRichContent(nextCard);
    };

    stage.querySelectorAll("[data-qch]").forEach((b) => {
      b.onclick = () => { state.quizChapter = b.dataset.qch; renderQuizBank(stage, course); };
    });
    stage.querySelectorAll("[data-qf]").forEach((b) => {
      b.onclick = () => { state.quizFilter = b.dataset.qf; renderQuizBank(stage, course); };
    });
    stage.querySelector("#btn-reset-quiz")?.addEventListener("click", () => {
      if (!confirm(`确定清空全部${noAnswerBank ? "教材练习" : course.id === "eia" ? "校订练习" : "随堂原题"}作答记录重刷吗？（错题本不受影响）`)) return;
      for (const q of all) {
        delete state.progress.quizAnswers[q.id];
        delete state.progress.quizChecked[q.id];
        delete state.progress.quizDrafts[q.id];
      }
      saveProgress();
      renderQuizBank(stage, course);
    });

    for (const q of list) {
      const el = stage.querySelector(`#q_${CSS.escape(q.id)}`);
      if (el) bindQuizCard(el, q);
    }

    await enhanceRichContent(stage);
    if (opts.qid) {
      document.getElementById(`q_${opts.qid}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  // ---- 4B. 100 分全真模拟卷（限时模考 / 逐题精练 · 零抖动局部更新 + 草稿持久化 + 严格/半宽多选规则 + 交互加试） ----
  function round1(x) { return Math.round(x * 10) / 10; }

  function gradeObjective(q, pickedArr) {
    const picked = (pickedArr || []).slice().sort();
    const truth = (q.answer_keys || []).slice().sort();
    if (!truth.length) return { score: 0, status: "neutral" };
    if (picked.join("") === truth.join("")) return { score: q.points, status: "right" };
    if (q.kind === "multi" && q.multi_partial_credit === true && picked.length > 0 && picked.every((k) => truth.includes(k))) {
      return { score: round1(q.points * 0.5), status: "partial" };
    }
    return { score: 0, status: "wrong" };
  }

  function persistActiveExamDraft() {
    const ea = state.examActive;
    if (!ea) return;
    const key = `${ea.courseId}_${ea.mode}`;
    state.progress.mockDrafts[key] = {
      answers: ea.answers,
      flags: ea.flags,
      revealed: ea.revealed,
      selfScores: ea.selfScores,
      submitted: ea.submitted,
      secondsLeft: ea.secondsLeft,
    };
    saveProgress();
  }

  function startMockTimerIfNeeded(stage, course) {
    const ea = state.examActive;
    if (!ea || ea.mode !== "mock_timed" || ea.submitted || ea.paused || ea.timerId) return;
    ea.timerId = setInterval(() => {
      if (!state.examActive || state.examActive !== ea || ea.submitted || ea.paused) {
        clearInterval(ea.timerId);
        ea.timerId = null;
        return;
      }
      ea.secondsLeft = Math.max(0, ea.secondsLeft - 1);
      const tv = document.getElementById("mock-timer-val");
      if (tv) {
        tv.textContent = fmtSec(ea.secondsLeft);
        tv.classList.toggle("urgent", ea.secondsLeft < 600);
      }
      // 每 15 秒静默保存一次剩余时间，避免刷新丢失倒计时
      if (ea.secondsLeft % 15 === 0) persistActiveExamDraft();
      if (ea.secondsLeft === 0) {
        clearInterval(ea.timerId);
        ea.timerId = null;
        submitMockExam(stage, course);
      }
    }, 1000);
  }

  function buildScoreBannerHtml(exam, ea) {
    if (!ea.submitted) return "";
    const allQs = exam.sections.flatMap((s) => s.questions);
    let objGot = 0, objMax = 0, subjGot = 0, subjMax = 0;
    for (const q of allQs) {
      if (["single", "multi", "judge"].includes(q.kind)) {
        objMax += q.points;
        objGot += gradeObjective(q, ea.answers[q.id]).score;
      } else {
        subjMax += q.points;
        subjGot += Number(ea.selfScores[q.id] ?? 0);
      }
    }
    const totalGot = round1(objGot + subjGot);
    return `
      <div class="score-banner">
        <div>
          <div style="font-size:12.5px;font-weight:700;color:var(--accent)">本卷实时成绩（客观自动判分 + 主观采分点自评）</div>
          <div style="display:flex;align-items:baseline;gap:14px;margin-top:6px;flex-wrap:wrap">
            <span class="score-big">${totalGot} <span style="font-size:18px;font-weight:600">/ ${exam.total_score}</span></span>
            <span class="muted">客观题 ${round1(objGot)}/${round1(objMax)} · 填空/主观自评 ${round1(subjGot)}/${round1(subjMax)}</span>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn-primary" id="btn-save-mock-score">💾 记录本次成绩</button>
          <button class="btn-secondary" id="btn-reset-mock">↺ 重新开始模考</button>
        </div>
      </div>`;
  }

  function updateAnswerSheetDot(stage, q, ea) {
    const dot = stage.querySelector(`[data-jump="mq_${q.id}"]`);
    if (!dot) return;
    let cls = "q-dot";
    const hasAns = Array.isArray(ea.answers[q.id]) ? ea.answers[q.id].length > 0 : Boolean(String(ea.answers[q.id] || "").trim());
    if (ea.submitted && ["single", "multi", "judge"].includes(q.kind)) {
      const g = gradeObjective(q, ea.answers[q.id]);
      cls += g.status === "right" ? " correct" : " wrong";
    } else if (hasAns) {
      cls += " answered";
    }
    if (ea.flags[q.id]) cls += " flagged";
    dot.className = cls;
  }

  async function renderMockExam(stage, course, opts = {}) {
    const exam = course.mock_exam;
    const isTimed = state.examMode === "mock_timed";
    const draftKey = `${course.id}_${state.examMode}`;

    if (!state.examActive || state.examActive.courseId !== course.id || state.examActive.mode !== state.examMode) {
      if (state.examActive?.timerId) clearInterval(state.examActive.timerId);
      const saved = state.progress.mockDrafts?.[draftKey];
      state.examActive = {
        courseId: course.id,
        mode: state.examMode,
        answers: saved?.answers ? { ...saved.answers } : {},
        flags: saved?.flags ? { ...saved.flags } : {},
        revealed: saved?.revealed ? { ...saved.revealed } : {},
        selfScores: saved?.selfScores ? { ...saved.selfScores } : {},
        submitted: Boolean(saved?.submitted),
        paused: false,
        secondsLeft: typeof saved?.secondsLeft === "number" ? saved.secondsLeft : exam.duration_min * 60,
        timerId: null,
      };
    }

    const ea = state.examActive;
    const allQs = exam.sections.flatMap((s) => s.questions);
    const qMap = new Map(allQs.map((q) => [q.id, q]));

    // 切回限时模考时自动恢复倒计时！
    startMockTimerIfNeeded(stage, course);

    const bonusQs = exam.bonus_questions || [];
    const bonusHtml = bonusQs.length ? `
      <div class="bonus-section-box" id="bonus-section-box">
        <h2 style="margin:0 0 6px;font-size:16.5px;color:var(--accent)">🧪 附卷 · 官方实验 5–6 高频加试交互自测（${bonusQs.length} 题）</h2>
        <p class="muted" style="margin:0 0 14px;font-size:12.5px">独立作答后点击「核对答案与解析」，避免直接瞄到答案；卡壳题可一键记入全科错题本。</p>
        ${bonusQs.map((bq) => renderBonusQuestionHtml(bq)).join("")}
      </div>` : (exam.bonus_md ? `<div class="card" style="margin-top:20px"><div class="prose">${mdToHtml(exam.bonus_md)}</div></div>` : "");

    stage.innerHTML = `
      <div id="score-banner-slot">${buildScoreBannerHtml(exam, ea)}</div>
      <div class="exam-layout">
        <aside class="sheet-panel">
          ${isTimed ? `
            <div class="timer-box">
              <div class="muted" style="font-size:11.5px" id="mock-timer-lbl">${ea.submitted ? "已交卷" : (ea.paused ? "倒计时已暂停" : "闭卷倒计时")}</div>
              <div class="timer-val ${ea.secondsLeft < 600 ? "urgent" : ""}" id="mock-timer-val">${fmtSec(ea.secondsLeft)}</div>
              ${!ea.submitted ? `<button class="chip-mini" id="btn-toggle-exam-timer" style="margin-top:6px">${ea.paused ? "▶ 继续计时" : "⏸ 暂停计时"}</button>` : ""}
            </div>` : `<div class="timer-box"><div style="font-weight:700;color:var(--accent)">🎯 逐题精练模式</div><div class="muted" style="font-size:11.5px">随时核对答案与推导</div></div>`}
          <div class="muted" style="font-size:12px">答题卡（${allQs.length} 题 · 满分 ${exam.total_score}）</div>
          <div class="q-num-grid">
            ${allQs.map((q) => {
              let cls = "";
              const hasAns = Array.isArray(ea.answers[q.id]) ? ea.answers[q.id].length > 0 : Boolean(String(ea.answers[q.id] || "").trim());
              if (ea.submitted && ["single", "multi", "judge"].includes(q.kind)) {
                const g = gradeObjective(q, ea.answers[q.id]);
                cls = g.status === "right" ? "correct" : "wrong";
              } else if (hasAns) cls = "answered";
              if (ea.flags[q.id]) cls += " flagged";
              return `<button class="q-dot ${cls}" data-jump="mq_${q.id}">${q.global_num}</button>`;
            }).join("")}
          </div>
          ${!ea.submitted && isTimed
            ? `<button class="btn-primary" id="btn-submit-exam" style="width:100%;justify-content:center">交卷并自动判分</button>`
            : `<button class="btn-secondary" id="btn-reset-mock-side" style="width:100%;justify-content:center">↺ 重置本卷</button>`}
        </aside>

        <div id="mock-questions-col">
          ${exam.sections.map((sec) => {
            const hasMulti = sec.questions.some((x) => x.kind === "multi");
            const ruleBadge = hasMulti
              ? `<span class="exam-rule-badge ${sec.multi_partial_credit ? "partial" : "strict"}">${sec.multi_partial_credit ? "多选：少选得半分" : "多选严格判分：少选/错选 0 分"}</span>`
              : "";
            return `
              <h2 style="margin:6px 0 12px;font-size:16.5px;color:var(--accent)">${escapeHtml(sec.title)}${ruleBadge}</h2>
              ${sec.questions.map((q) => renderSingleMockQuestion(q, ea, isTimed)).join("")}
            `;
          }).join("")}
          ${bonusHtml}
        </div>
      </div>
    `;

    const refreshScoreBanner = () => {
      const slot = stage.querySelector("#score-banner-slot");
      if (!slot) return;
      slot.innerHTML = buildScoreBannerHtml(exam, ea);
      bindScoreBannerButtons();
    };

    const resetFn = () => {
      if (state.examActive?.timerId) clearInterval(state.examActive.timerId);
      delete state.progress.mockDrafts[draftKey];
      state.examActive = null;
      saveProgress();
      renderMockExam(stage, course);
    };

    const bindScoreBannerButtons = () => {
      stage.querySelector("#btn-reset-mock")?.addEventListener("click", resetFn);
      stage.querySelector("#btn-save-mock-score")?.addEventListener("click", () => {
        let tot = 0;
        for (const q of allQs) {
          if (["single", "multi", "judge"].includes(q.kind)) tot += gradeObjective(q, ea.answers[q.id]).score;
          else tot += Number(ea.selfScores[q.id] ?? 0);
        }
        tot = round1(tot);
        const prev = state.progress.mockBest[course.id] || { score: 0, history: [] };
        const hist = [...(prev.history || []), { score: tot, date: new Date().toLocaleString("zh-CN") }];
        state.progress.mockBest[course.id] = {
          score: Math.max(prev.score || 0, tot),
          date: new Date().toLocaleDateString("zh-CN"),
          history: hist.slice(-10),
        };
        saveProgress();
        toast(`已保存成绩 ${tot} 分（历史最高 ${state.progress.mockBest[course.id].score} 分）`);
      });
    };
    bindScoreBannerButtons();

    // 绑定单题事件（所有交互均为局部无抖动更新！）
    const bindSingleMockCard = (cardEl, q) => {
      cardEl.querySelectorAll(".opt-btn[data-mqid]").forEach((b) => {
        b.onclick = () => {
          if (ea.submitted) return;
          const key = b.dataset.okey;
          const isMulti = b.dataset.multi === "1";
          const cur = new Set(ea.answers[q.id] || []);
          if (isMulti) {
            if (cur.has(key)) cur.delete(key); else cur.add(key);
          } else {
            cur.clear(); cur.add(key);
          }
          ea.answers[q.id] = [...cur].sort();
          persistActiveExamDraft();
          // 局部更新本题按钮高亮 + 答题卡圆点，零全局重绘！
          cardEl.querySelectorAll(".opt-btn[data-mqid]").forEach((btn) => {
            btn.classList.toggle("selected", cur.has(btn.dataset.okey));
          });
          updateAnswerSheetDot(stage, q, ea);
        };
      });

      cardEl.querySelector("[data-mtxt]")?.addEventListener("input", (e) => {
        ea.answers[q.id] = e.target.value;
        updateAnswerSheetDot(stage, q, ea);
        persistActiveExamDraft();
      });

      cardEl.querySelector("[data-mflag]")?.addEventListener("click", (e) => {
        ea.flags[q.id] = !ea.flags[q.id];
        e.currentTarget.textContent = ea.flags[q.id] ? "🚩 已标疑" : "⚑ 标疑";
        updateAnswerSheetDot(stage, q, ea);
        persistActiveExamDraft();
      });

      cardEl.querySelector("[data-mrev]")?.addEventListener("click", async () => {
        ea.revealed[q.id] = !ea.revealed[q.id];
        if (ea.revealed[q.id] && ["single", "multi", "judge"].includes(q.kind)) {
          const g = gradeObjective(q, ea.answers[q.id]);
          if (g.status !== "right") pushMockQuestionToWrongBook(course, q);
        }
        persistActiveExamDraft();
        await replaceMockCard(cardEl, q);
      });

      cardEl.querySelectorAll("[data-selfscore]").forEach((b) => {
        b.onclick = () => {
          const val = Number(b.dataset.selfscore);
          ea.selfScores[q.id] = val;
          if (val < q.points * 0.8) pushMockQuestionToWrongBook(course, q);
          persistActiveExamDraft();
          cardEl.querySelectorAll("[data-selfscore]").forEach((btn) =>
            btn.classList.toggle("active", Number(btn.dataset.selfscore) === val)
          );
          if (ea.submitted) refreshScoreBanner();
        };
      });

      cardEl.querySelector("[data-addwb]")?.addEventListener("click", () => {
        pushMockQuestionToWrongBook(course, q);
        toast("已收入全科错题本");
      });
    };

    const replaceMockCard = async (oldCard, q) => {
      const tmp = document.createElement("div");
      tmp.innerHTML = renderSingleMockQuestion(q, ea, isTimed);
      const nextCard = tmp.firstElementChild;
      oldCard.replaceWith(nextCard);
      bindSingleMockCard(nextCard, q);
      updateAnswerSheetDot(stage, q, ea);
      await enhanceRichContent(nextCard);
    };

    for (const q of allQs) {
      const cardEl = stage.querySelector(`#mq_${CSS.escape(q.id)}`);
      if (cardEl) bindSingleMockCard(cardEl, q);
    }

    // 绑定附卷加试题（实验 5–6 交互自测 · 全量持久化）
    if (!state.progress.bonusState) state.progress.bonusState = {};
    const bindBonusCard = (cardEl, bq) => {
      cardEl.querySelectorAll(".opt-btn[data-bqid]").forEach((b) => {
        b.onclick = () => {
          const st = state.progress.bonusState[bq.id] || { picked: [], revealed: false, draft: "" };
          if (st.revealed) return;
          const key = b.dataset.okey;
          const cur = new Set(st.picked || []);
          if (bq.kind === "multi") {
            if (cur.has(key)) cur.delete(key); else cur.add(key);
          } else {
            cur.clear(); cur.add(key);
          }
          st.picked = [...cur].sort();
          state.progress.bonusState[bq.id] = st;
          saveProgress();
          cardEl.querySelectorAll(".opt-btn[data-bqid]").forEach((btn) =>
            btn.classList.toggle("selected", cur.has(btn.dataset.okey))
          );
        };
      });
      cardEl.querySelector("[data-bdraft]")?.addEventListener("input", (e) => {
        const st = state.progress.bonusState[bq.id] || { picked: [], revealed: false, draft: "" };
        st.draft = e.target.value;
        state.progress.bonusState[bq.id] = st;
        saveProgress();
      });
      cardEl.querySelector("[data-brev]")?.addEventListener("click", async () => {
        const st = state.progress.bonusState[bq.id] || { picked: [], revealed: false, draft: "" };
        st.revealed = !st.revealed;
        state.progress.bonusState[bq.id] = st;
        saveProgress();
        const tmp = document.createElement("div");
        tmp.innerHTML = renderBonusQuestionHtml(bq);
        const nextCard = tmp.firstElementChild;
        cardEl.replaceWith(nextCard);
        bindBonusCard(nextCard, bq);
        await enhanceRichContent(nextCard);
      });
      cardEl.querySelector("[data-bwb]")?.addEventListener("click", () => {
        addToWrongBook({
          id: bq.id,
          courseId: course.id,
          courseName: course.name,
          source: "期末模拟卷",
          title: `附卷加试第${bq.num}题 · ${bq.stem.replace(/\*\*/g, "").slice(0, 42)}`,
          stem: bq.stem + (bq.options?.length ? "\n\n" + bq.options.map((o) => `- ${o.key}. ${o.text}`).join("\n") : ""),
          answer_md: bq.answer_md,
          explanation_md: bq.answer_md,
        });
        toast("已将附卷加试题收入错题本");
      });
    };
    for (const bq of bonusQs) {
      const cardEl = stage.querySelector(`#bq_${CSS.escape(bq.id)}`);
      if (cardEl) bindBonusCard(cardEl, bq);
    }

    // 答题卡跳转
    stage.querySelectorAll("[data-jump]").forEach((b) => {
      b.onclick = () => document.getElementById(b.dataset.jump)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });

    // 暂停/继续计时器按钮
    stage.querySelector("#btn-toggle-exam-timer")?.addEventListener("click", (e) => {
      ea.paused = !ea.paused;
      if (ea.paused && ea.timerId) {
        clearInterval(ea.timerId);
        ea.timerId = null;
      } else {
        startMockTimerIfNeeded(stage, course);
      }
      e.currentTarget.textContent = ea.paused ? "▶ 继续计时" : "⏸ 暂停计时";
      const lbl = stage.querySelector("#mock-timer-lbl");
      if (lbl) lbl.textContent = ea.paused ? "倒计时已暂停" : "闭卷倒计时";
      persistActiveExamDraft();
    });

    stage.querySelector("#btn-submit-exam")?.addEventListener("click", () => submitMockExam(stage, course));
    stage.querySelector("#btn-reset-mock-side")?.addEventListener("click", resetFn);

    await enhanceRichContent(stage);
    if (opts.qid) {
      document.getElementById(`mq_${opts.qid}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function renderBonusQuestionHtml(bq) {
    const st = (state.progress.bonusState || {})[bq.id] || { picked: [], revealed: false, draft: "" };
    const isObj = bq.options && bq.options.length > 0 && bq.answer_keys && bq.answer_keys.length > 0;
    let status = "";
    if (st.revealed && isObj) {
      status = (st.picked || []).slice().sort().join("") === bq.answer_keys.slice().sort().join("") ? "is-right" : "is-wrong";
    }
    return `
      <div class="q-card" id="bq_${bq.id}">
        <div class="q-card-head">
          <span><strong>附卷第 ${bq.num} 题</strong> · <span class="tag">${isObj ? (bq.kind === "multi" ? "多选" : "单选") : "简答/计算"}</span></span>
          <div style="display:flex;gap:6px">
            <button class="chip-mini" data-bwb="${bq.id}">🎯 记入错题本</button>
            <button class="chip-mini" data-brev="${bq.id}">${st.revealed ? "隐藏解析" : "核对答案与解析"}</button>
          </div>
        </div>
        <div class="q-stem">${mdToHtml(bq.stem)}</div>
        ${bq.options?.length ? `
          <div class="opt-list">
            ${bq.options.map((op) => {
              const sel = (st.picked || []).includes(op.key);
              let cls = sel ? "selected" : "";
              if (st.revealed && isObj) {
                if (bq.answer_keys.includes(op.key)) cls = sel ? "opt-correct selected" : "opt-correct opt-missed";
                else if (sel) cls = "opt-wrong selected";
              }
              return `
                <button class="opt-btn ${cls}" data-bqid="${bq.id}" data-okey="${op.key}">
                  <span class="opt-key">${op.key}</span>
                  <span>${mdToHtml(op.text)}</span>
                </button>`;
            }).join("")}
          </div>` : `<textarea class="answer-input" rows="3" data-bdraft="${bq.id}" placeholder="先口述或写下核心机理/计算步骤（自动保存），再点击右上角核对解析...">${escapeHtml(st.draft || "")}</textarea>`}
        ${st.revealed ? `<div class="ans-reveal ${status}">${mdToHtml(bq.answer_md)}</div>` : ""}
      </div>`;
  }

  function renderSingleMockQuestion(q, ea, isTimed) {
    const isObj = ["single", "multi", "judge"].includes(q.kind);
    const showAns = ea.submitted || (!isTimed && ea.revealed[q.id]);
    const picked = ea.answers[q.id] || (isObj ? [] : "");
    const g = isObj && showAns ? gradeObjective(q, picked) : null;
    const kindLbl = { single: "单选", multi: "多选", judge: "判断", blank: "填空", subjective: "主观/计算" }[q.kind];

    let inputHtml = "";
    if (isObj) {
      inputHtml = `<div class="opt-list">
        ${q.options.map((op) => {
          const sel = picked.includes(op.key);
          let cls = sel ? "selected" : "";
          if (showAns) {
            if (q.answer_keys.includes(op.key)) cls = sel ? "opt-correct selected" : "opt-correct opt-missed";
            else if (sel) cls = "opt-wrong selected";
          }
          return `
            <button class="opt-btn ${cls}" data-mqid="${q.id}" data-okey="${op.key}" data-multi="${q.kind === "multi" ? "1" : "0"}">
              <span class="opt-key">${op.key}</span>
              <span>${mdToHtml(op.text)}</span>
            </button>`;
        }).join("")}
      </div>`;
    } else {
      inputHtml = `<textarea class="answer-input" rows="${q.kind === "blank" ? 2 : 4}" data-mtxt="${q.id}" placeholder="${q.kind === "blank" ? "在此填入答案..." : "在此写下核心采分点或计算步骤草稿（自动保存）..."}">${escapeHtml(picked)}</textarea>`;
    }

    let ansHtml = "";
    if (showAns) {
      const cls = g ? (g.status === "right" ? "is-right" : (g.status === "partial" ? "is-partial" : "is-wrong")) : "";
      const selfVal = ea.selfScores[q.id];
      const selfRow = !isObj ? `
        <div class="self-grade-row">
          <span>对照采分点自评得分（满分 ${q.points} 分）：</span>
          ${[0, 0.5, 0.8, 1].map((r) => {
            const v = round1(q.points * r);
            const active = selfVal === v ? "active" : "";
            return `<button class="pill ${active}" data-sqid="${q.id}" data-selfscore="${v}">${v} 分</button>`;
          }).join("")}
          <button class="btn-ghost" data-addwb="${q.id}" style="margin-left:auto">🎯 记入错题本</button>
        </div>` : "";
      const calibrated = q.answer_status === "calibrated_reference_answer";
      const answerLabel = calibrated ? "校订参考答案" : "正确答案";
      const objHeader = g
        ? (g.status === "right"
            ? (calibrated ? `✓ 与校订参考答案一致（训练 +${g.score} 分）` : `✓ 正确（+${g.score} 分）`)
            : g.status === "partial"
              ? `◐ 少选得半分（训练 +${g.score} 分）· ${answerLabel}：${q.answer_keys.join("")}`
              : `✗ ${q.kind === "multi" && !q.multi_partial_credit ? "未全选/错选不得分" : (calibrated ? "与校订参考答案不一致" : "错误")}（训练 0 分）· ${answerLabel}：${q.answer_keys.join("")}`)
        : (calibrated ? "校订参考答案与复核要点（训练自评，非教师评分）" : "参考答案与采分标准");
      ansHtml = `
        <div class="ans-reveal ${cls}">
          <div style="font-weight:750;margin-bottom:4px">${objHeader}</div>
          ${!isObj ? mdToHtml(q.answer_md) : ""}
          ${q.explanation_md && q.explanation_md !== q.answer_md ? `<div style="margin-top:6px">${mdToHtml(q.explanation_md)}</div>` : ""}
          ${selfRow}
        </div>`;
    }

    return `
      <div class="q-card" id="mq_${q.id}">
        <div class="q-card-head">
          <span><strong>第 ${q.global_num} 题</strong> · <span class="tag">${kindLbl}</span> · ${q.points} 分${q.kind === "multi" ? ` · <span class="muted">${q.multi_partial_credit ? "少选得半分" : "少选/错选 0 分"}</span>` : ""}</span>
          <div style="display:flex;gap:6px">
            <button class="chip-mini" data-mflag="${q.id}">${ea.flags[q.id] ? "🚩 已标疑" : "⚑ 标疑"}</button>
            ${!isTimed ? `<button class="chip-mini" data-mrev="${q.id}">${showAns ? "隐藏答案" : "核对答案"}</button>` : ""}
          </div>
        </div>
        <div class="q-stem">${mdToHtml(q.stem)}</div>
        ${inputHtml}
        ${ansHtml}
      </div>`;
  }

  function pushMockQuestionToWrongBook(course, q) {
    addToWrongBook({
      id: q.id,
      courseId: course.id,
      courseName: course.name,
      source: "期末模拟卷",
      title: `模拟卷第${q.global_num}题 · ${q.stem.replace(/\*\*/g, "").slice(0, 42)}`,
      stem: q.stem + (q.options?.length ? "\n\n" + q.options.map((o) => `- ${o.key}. ${o.text}`).join("\n") : ""),
      answer_md: q.answer_keys?.length ? `${q.answer_status === "calibrated_reference_answer" ? "校订参考答案" : "正确答案"}：**${q.answer_keys.join("")}**` : q.answer_md,
      explanation_md: q.explanation_md || q.answer_md,
    });
  }

  function submitMockExam(stage, course) {
    const ea = state.examActive;
    if (!ea) return;
    if (ea.timerId) clearInterval(ea.timerId);
    ea.timerId = null;
    ea.submitted = true;
    ea.paused = false;

    let wrongAdded = 0;
    const allQs = course.mock_exam.sections.flatMap((s) => s.questions);
    for (const q of allQs) {
      if (["single", "multi", "judge"].includes(q.kind)) {
        const g = gradeObjective(q, ea.answers[q.id]);
        if (g.status !== "right") {
          pushMockQuestionToWrongBook(course, q);
          wrongAdded++;
        }
      }
    }
    persistActiveExamDraft();
    toast(`已交卷！客观题自动判分完毕，${wrongAdded} 道错题已自动沉淀至错题本`);
    renderMockExam(stage, course);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // ==================== 视图 5：全科错题本（双维筛选 + 交互式错题重刷闭环） ====================
  function addToWrongBook(item) {
    const prev = state.progress.wrongBook[item.id];
    state.progress.wrongBook[item.id] = {
      ...item,
      note: prev?.note || "",
      addedAt: prev?.addedAt || new Date().toLocaleDateString("zh-CN"),
    };
    saveProgress();
  }

  async function renderWrongBook(root) {
    const all = Object.values(state.progress.wrongBook || {});
    const scopedAll = Array.isArray(state.wbCourseIds)
      ? all.filter((w) => state.wbCourseIds.includes(w.courseId))
      : all;
    const coursesPresent = [...new Map(scopedAll.map((w) => [w.courseId, w.courseName])).entries()];
    const sourcesPresent = [...new Set(scopedAll.map((w) => w.source).filter(Boolean))];
    if (state.wbCourseFilter !== "all" && !coursesPresent.some(([cid]) => cid === state.wbCourseFilter)) {
      state.wbCourseFilter = "all";
    }
    if (state.wbSourceFilter !== "all" && !sourcesPresent.includes(state.wbSourceFilter)) {
      state.wbSourceFilter = "all";
    }
    let list = scopedAll;
    if (state.wbCourseFilter !== "all") list = list.filter((x) => x.courseId === state.wbCourseFilter);
    if (state.wbSourceFilter !== "all") list = list.filter((x) => x.source === state.wbSourceFilter);

    // 交互式重刷模式
    if (state.wbDrillMode) {
      await renderWrongBookDrill(root);
      return;
    }

    root.innerHTML = `
      <div class="exam-top-bar">
        <div>
          <h1 style="margin:0;font-size:21px;font-weight:800">🎯 ${state.wbCourseIds ? `定向 ${state.wbCourseIds.length} 科` : "全科"}错题本（待攻克 ${scopedAll.length} 条）</h1>
          <div class="muted" style="font-size:12.5px;margin-top:3px">闪卡「不会」、随堂原题、压轴专训或模拟卷失分都会自动沉淀；每日任务中的错题日清可一键交互重刷</div>
        </div>
        <div class="toolbar-group">
          ${list.length ? `<button class="btn-primary" id="btn-wb-start-drill">⚡ 交互重刷当前 ${list.length} 题</button>` : ""}
        </div>
      </div>

      ${all.length ? `
        <div class="wb-toolbar">
          <div class="toolbar-group">
            <button class="pill ${state.wbCourseFilter === "all" ? "active" : ""}" data-wbc="all">全部课程 (${scopedAll.length})</button>
            ${coursesPresent.map(([cid, cname]) => `<button class="pill ${state.wbCourseFilter === cid ? "active" : ""}" data-wbc="${cid}">${escapeHtml(cname)}</button>`).join("")}
          </div>
          <div class="toolbar-group">
            <button class="pill ${state.wbSourceFilter === "all" ? "active" : ""}" data-wbs="all">全部来源</button>
            ${sourcesPresent.map((src) => `<button class="pill ${state.wbSourceFilter === src ? "active" : ""}" data-wbs="${escapeHtml(src)}">${escapeHtml(src)}</button>`).join("")}
          </div>
        </div>` : ""}

      ${list.length === 0 ? `
        <div class="card" style="text-align:center;padding:56px 24px">
          <div style="font-size:40px;margin-bottom:10px">✨</div>
          <h2 style="margin:0 0 8px">${all.length === 0 ? "当前错题本干干净净！" : "当前筛选条件下已清空！"}</h2>
          <p class="muted">回到本课程的习题或复习点，卡壳题会自动收进这里，便于之后回练。</p>
          <div style="display:flex;justify-content:center;gap:10px;margin-top:16px">
            <button class="btn-primary" id="wb-go-quiz">🔥 刷水污染 39 随堂原题</button>
            <button class="btn-secondary" id="wb-go-fc">⚡ 刷全科科学闪卡</button>
          </div>
        </div>
      ` : `
        <div id="wb-list">
          ${list.map((w) => `
            <div class="wb-item">
              <div class="q-card-head">
                <span><span class="tag P0">${escapeHtml(w.courseName)}</span> · <span class="tag">${escapeHtml(w.source)}</span> · 收录于 ${escapeHtml(w.addedAt)}</span>
                <button class="btn-secondary" data-wbdel="${escapeHtml(w.id)}" style="padding:4px 10px;font-size:12px">✓ 已攻克移出</button>
              </div>
              <div class="q-stem">${mdToHtml(w.stem)}</div>
              <details>
                <summary>${String(w.source || "").includes("教材") ? "查看回教材核对说明" : "点击核对参考答案与解析"}</summary>
                <div style="margin-top:8px">${mdToHtml(w.answer_md)}${w.explanation_md && w.explanation_md !== w.answer_md ? `<hr/>${mdToHtml(w.explanation_md)}` : ""}</div>
              </details>
              ${w.source_evidence?.pdf_page ? `<button class="btn-ghost" data-wbsource="${escapeHtml(w.id)}" data-page="${w.source_evidence.pdf_page}" data-doc="${escapeHtml(w.source_evidence.doc_key || w.source_evidence.pdf_name || w.source_evidence.rel_dir || "")}" data-course="${escapeHtml(w.courseId)}">↗ 回本源 p.${w.source_evidence.pdf_page}</button>` : ""}
              <input class="wb-note" data-wbnote="${escapeHtml(w.id)}" value="${escapeHtml(w.note || "")}" placeholder="写一句错因反思（自动保存）：例如 忘乘×3折算 / 看错符号..." />
            </div>`).join("")}
        </div>
      `}
    `;

    root.querySelector("#btn-wb-start-drill")?.addEventListener("click", () => {
      state.wbDrillMode = true;
      state.wbDrillQueue = list.slice();
      state.wbDrillIdx = 0;
      state.wbDrillFlipped = false;
      renderWrongBook(root);
    });
    root.querySelectorAll("[data-wbc]").forEach((b) => {
      b.onclick = () => { state.wbCourseFilter = b.dataset.wbc; renderWrongBook(root); };
    });
    root.querySelectorAll("[data-wbs]").forEach((b) => {
      b.onclick = () => { state.wbSourceFilter = b.dataset.wbs; renderWrongBook(root); };
    });
    root.querySelectorAll("[data-wbdel]").forEach((b) => {
      b.onclick = () => {
        delete state.progress.wrongBook[b.dataset.wbdel];
        saveProgress();
        toast("太棒了！已将该题移出错题本");
        renderWrongBook(root);
      };
    });
    root.querySelectorAll("[data-wbsource]").forEach((btn) => {
      btn.onclick = () => navigate("source", { courseId: btn.dataset.course, sourcePage: Number(btn.dataset.page), sourceDoc: btn.dataset.doc || "all", sourceChapter: "all" });
    });
    root.querySelectorAll("[data-wbnote]").forEach((inp) => {
      inp.onchange = () => {
        const rec = state.progress.wrongBook[inp.dataset.wbnote];
        if (rec) { rec.note = inp.value; saveProgress(); }
      };
    });
    root.querySelector("#wb-go-quiz")?.addEventListener("click", () => navigate("exam", { courseId: "water_pollution", examMode: "quiz_bank" }));
    root.querySelector("#wb-go-fc")?.addEventListener("click", () => { state.fcScope = "all"; state.fcCourseIds = null; navigate("flashcards"); });

    await enhanceRichContent(root.querySelector("#wb-list"));
  }

  async function renderWrongBookDrill(root) {
    const cur = state.wbDrillQueue[state.wbDrillIdx];
    const total = state.wbDrillQueue.length;
    const pct = total ? Math.round((state.wbDrillIdx * 100) / total) : 100;

    root.innerHTML = `
      <div class="fc-stage-wrap">
        <div class="fc-bar">
          <div>
            <h2 style="margin:0;font-size:18px;font-weight:800">⚡ 错题本交互重刷模式</h2>
            <div class="muted" style="font-size:12px">闭眼回忆解法与采分点，彻底攻克后一键移出错题本（Space 翻面 · 1 再刷 · 2 移出）</div>
          </div>
          <button class="btn-secondary" id="btn-wb-exit-drill">← 返回错题清单</button>
        </div>

        <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px">
          <div class="progress-bar" style="flex:1"><div class="progress-fill" style="width:${pct}%"></div></div>
          <span class="muted" style="font-size:12.5px;font-variant-numeric:tabular-nums">${total ? `${Math.min(state.wbDrillIdx + 1, total)} / ${total}` : "0 / 0"}</span>
        </div>

        ${cur ? `
          <div class="fc-card" id="wb-drill-card">
            <div>
              <div class="fc-card-top">
                <span><span class="tag P0">${escapeHtml(cur.courseName)}</span> · <span class="tag">${escapeHtml(cur.source)}</span></span>
                <span>快捷键：空格揭晓 · 1 留待再刷 · 2 已攻克移出</span>
              </div>
              <div class="fc-front">${mdToHtml(cur.stem)}</div>
              ${state.wbDrillFlipped ? `
                <div class="fc-back-wrap">
                  ${mdToHtml(cur.answer_md)}
                  ${cur.explanation_md && cur.explanation_md !== cur.answer_md ? `<hr/>${mdToHtml(cur.explanation_md)}` : ""}
                  ${cur.note ? `<div style="margin-top:10px;padding:8px 12px;border-radius:8px;background:var(--amber-soft);font-size:13px"><strong>📝 你的反思笔记：</strong>${escapeHtml(cur.note)}</div>` : ""}
                </div>` : ""}
            </div>
            <div class="fc-hint">${state.wbDrillFlipped ? "请诚实检验是否已彻底理解并能独立写出满分答案" : "先独立回忆答案与陷阱，再点击卡片或按 [Space] 核对"}</div>
          </div>

          ${state.wbDrillFlipped ? `
            <div class="wb-drill-actions">
              <button class="rate-btn r1" id="btn-drill-again"><div class="r-lbl">1 · 仍有点糊涂</div><div class="r-sub">留在错题本，本轮末尾再抽一次</div></button>
              <button class="rate-btn r4" id="btn-drill-master"><div class="r-lbl">2 · 已彻底攻克</div><div class="r-sub">立即移出错题本</div></button>
            </div>` : `
            <div style="text-align:center;margin-top:16px">
              <button class="btn-primary" id="btn-drill-flip" style="padding:11px 32px;font-size:15px">核对答案与解析（Space）</button>
            </div>`}
        ` : `
          <div class="card" style="text-align:center;padding:54px 24px">
            <div style="font-size:40px;margin-bottom:8px">🏆</div>
            <h2 style="margin:0 0 8px">本轮错题交互重刷圆满结束！</h2>
            <p class="muted">剩余待攻克错题：${Object.keys(state.progress.wrongBook || {}).length} 条。</p>
            <button class="btn-primary" id="btn-wb-finish-drill" style="margin-top:14px">返回错题本</button>
          </div>
        `}
      </div>
    `;

    root.querySelector("#btn-wb-exit-drill").onclick = () => { state.wbDrillMode = false; renderWrongBook(root); };
    root.querySelector("#btn-wb-finish-drill")?.addEventListener("click", () => { state.wbDrillMode = false; renderWrongBook(root); });
    root.querySelector("#wb-drill-card")?.addEventListener("click", () => {
      if (!state.wbDrillFlipped) { state.wbDrillFlipped = true; renderWrongBookDrill(root); }
    });
    root.querySelector("#btn-drill-flip")?.addEventListener("click", () => {
      state.wbDrillFlipped = true;
      renderWrongBookDrill(root);
    });
    root.querySelector("#btn-drill-again")?.addEventListener("click", () => handleWrongDrillAction("again", root));
    root.querySelector("#btn-drill-master")?.addEventListener("click", () => handleWrongDrillAction("master", root));

    await enhanceRichContent(root.querySelector("#wb-drill-card"));
  }

  function handleWrongDrillAction(action, root) {
    const cur = state.wbDrillQueue[state.wbDrillIdx];
    if (!cur) return;
    if (action === "master") {
      delete state.progress.wrongBook[cur.id];
      saveProgress();
      toast("✓ 已彻底攻克并移出错题本！");
    } else {
      state.wbDrillQueue.push(cur);
    }
    state.wbDrillIdx += 1;
    state.wbDrillFlipped = false;
    renderWrongBookDrill(root);
  }

  // ==================== 全局 Ctrl+K 聚光灯搜索（完整 ↑/↓/Enter 键盘导航） ====================
  async function openSpotlight() {
    const modal = document.getElementById("search-modal");
    modal.classList.remove("hidden");
    const inp = document.getElementById("spotlight-input");
    inp.value = "";
    inp.focus();
    await ensureSearchIndex();
    renderSpotlightResults(inp.value);
  }

  function closeSpotlight() {
    document.getElementById("search-modal").classList.add("hidden");
  }

  function triggerSpotlightItem(item) {
    if (!item) return;
    const t = item.target || {};
    closeSpotlight();
    if (t.view === "source") {
      navigate("source", { courseId: t.course, sourceChapter: t.ch || "all", sourcePage: t.page || null, sourceDoc: t.doc || "all" });
    } else if (t.view === "review") {
      navigate("review", { courseId: t.course, point: t.point, reviewMode: "points" });
    } else if (t.view === "practice") {
      navigate("practice", { courseId: t.course, examMode: t.mode, qid: t.qid });
    } else if (t.view === "reader") {
      navigate("review", { courseId: t.course, point: t.sec });
    } else if (t.view === "flashcards") {
      navigate("review", { courseId: t.course, point: t.card });
    } else if (t.view === "exam") {
      navigate("practice", { courseId: t.course, examMode: t.mode, qid: t.qid });
    }
  }

  function updateSpotlightFocus(nextIdx) {
    const resEl = document.getElementById("spotlight-results");
    const items = resEl?.querySelectorAll(".sr-item") || [];
    if (!items.length) return;
    state.sfFocusIdx = (nextIdx + items.length) % items.length;
    items.forEach((el, i) => {
      const focused = i === state.sfFocusIdx;
      el.classList.toggle("focused", focused);
      if (focused) el.scrollIntoView({ block: "nearest" });
    });
  }

  function renderSpotlightResults(query) {
    const resEl = document.getElementById("spotlight-results");
    const idx = state.searchIndex || [];
    const q = (query || "").trim().toLowerCase();
    const typeLabels = { source: "资料", review: "复习点", practice: "习题", visual: "归档视觉", guide: "归档资料", card: "复习点", quiz: "习题", drill: "习题", mock: "习题", slide: "资料" };

    let filtered = idx;
    if (state.sfKind !== "all") filtered = filtered.filter((x) => x.t === state.sfKind);

    const sortCoreFirst = (arr) => arr.slice().sort((a, b) => {
      const pa = a.es === "core_exam" ? 0 : 1;
      const pb = b.es === "core_exam" ? 0 : 1;
      return pa - pb;
    });

    let matches;
    if (!q) {
      const defPool = filtered.filter((x) => x.t === "review" || x.t === "source");
      matches = sortCoreFirst(defPool.length ? defPool : filtered).slice(0, 16);
    } else {
      const terms = q.split(/\s+/).filter(Boolean);
      const rawHits = filtered.filter((x) => {
        const hay = `${x.cn} ${x.title} ${x.text}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
      matches = sortCoreFirst(rawHits).slice(0, 32);
    }

    state.sfMatches = matches;
    state.sfFocusIdx = 0;

    if (!matches.length) {
      resEl.innerHTML = `<div class="muted" style="text-align:center;padding:32px">未找到包含「${escapeHtml(query)}」的内容</div>`;
      return;
    }

    const hl = (s) => {
      let out = escapeHtml(s);
      if (!q) return out;
      for (const term of q.split(/\s+/).filter(Boolean)) {
        const re = new RegExp(`(${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi");
        out = out.replace(re, "<mark>$1</mark>");
      }
      return out;
    };

    resEl.innerHTML = matches.map((m, i) => `
      <button class="sr-item ${i === 0 ? "focused" : ""}" data-sri="${i}">
        ${m.img ? `<img class="sr-thumb" src="${m.img}" alt="" />` : ""}
        <div style="min-width:0;flex:1">
          <div style="display:flex;align-items:center;gap:6px;margin-bottom:2px;flex-wrap:wrap">
            <span class="tag">${escapeHtml(m.cn)}</span>
            <span class="tag P1">${typeLabels[m.t] || m.t}</span>
            ${m.es === "no_exam" ? `<span class="tag NO_EXAM">免考参考</span>` : ""}
          </div>
          <div class="sr-title">${hl(m.title)}</div>
          <div class="sr-snippet">${hl(m.text.slice(0, 140))}</div>
        </div>
      </button>`).join("");

    resEl.querySelectorAll(".sr-item").forEach((btn, i) => {
      btn.onmouseenter = () => updateSpotlightFocus(i);
      btn.onclick = () => triggerSpotlightItem(matches[i]);
    });
  }

  // ==================== 原图高清灯箱（含 1.65× 放大镜模式） ====================
  function setLightboxZoom(zoomed) {
    state.lbZoomed = Boolean(zoomed);
    const pane = document.querySelector(".lightbox-img-pane");
    const btn = document.getElementById("lb-zoom");
    if (pane) pane.classList.toggle("zoomed", state.lbZoomed);
    if (btn) btn.textContent = state.lbZoomed ? "🔎 适应窗口" : "🔍 放大";
  }

  function openLightbox(slides, idx) {
    state.lbSlides = slides;
    state.lbIdx = idx;
    setLightboxZoom(false);
    document.getElementById("lightbox-modal").classList.remove("hidden");
    renderLightboxSlide();
  }

  function renderLightboxSlide() {
    const s = state.lbSlides[state.lbIdx];
    if (!s) return;
    setLightboxZoom(false);
    const titleStr = s.is_visual
      ? `🎨 ${s.title || "高清视觉一图流"}（${state.lbIdx + 1}/${state.lbSlides.length}）`
      : `第 ${s.ch_num} 章 · ${s.doc_label} · p${String(s.index).padStart(3, "0")}（${state.lbIdx + 1}/${state.lbSlides.length}）`;
    document.getElementById("lightbox-title").textContent = titleStr + (s.local_only ? " · 原图仅本地保留" : "");
    const image = document.getElementById("lightbox-img");
    if (s.local_only) {
      image.removeAttribute("src");
      image.alt = "该历史原图仅在本地工程保留，此处提供 OCR 文本";
      image.style.opacity = "0";
    } else {
      image.style.opacity = "1";
      image.src = s.img_url;
    }
    document.getElementById("lightbox-ocr").textContent = s.text || "（本页为纯图/图表页，无大段识别文本）";
  }

  function closeLightbox() {
    setLightboxZoom(false);
    document.getElementById("lightbox-modal").classList.add("hidden");
  }

  // ==================== 番茄专注钟 ====================
  function fmtSec(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function updatePomoUi() {
    document.getElementById("pomo-display").textContent = fmtSec(state.pomoSec);
    document.getElementById("btn-pomo-mode").textContent = state.pomoMode === "focus" ? "专注" : "回忆";
    document.getElementById("btn-pomo-toggle").textContent = state.pomoTimer ? "⏸" : "▶";
    document.getElementById("pomo-widget").classList.toggle("running", Boolean(state.pomoTimer));
  }

  function initPomodoro() {
    document.getElementById("btn-pomo-mode").onclick = () => {
      clearInterval(state.pomoTimer); state.pomoTimer = null;
      state.pomoMode = state.pomoMode === "focus" ? "recall" : "focus";
      state.pomoSec = state.pomoMode === "focus" ? 40 * 60 : 5 * 60;
      updatePomoUi();
    };
    document.getElementById("btn-pomo-toggle").onclick = () => {
      if (state.pomoTimer) {
        clearInterval(state.pomoTimer); state.pomoTimer = null;
      } else {
        state.pomoTimer = setInterval(() => {
          state.pomoSec = Math.max(0, state.pomoSec - 1);
          updatePomoUi();
          if (state.pomoSec === 0) {
            clearInterval(state.pomoTimer); state.pomoTimer = null;
            if (state.pomoMode === "focus") {
              if (!state.progress.focusMinutesByDate) state.progress.focusMinutesByDate = {};
              const key = todayKey();
              const block = Number(state.manifest?.study_plan?.planning_rules?.focus_block_minutes || 40);
              state.progress.focusMinutesByDate[key] = Number(state.progress.focusMinutesByDate[key] || 0) + block;
              saveProgress();
              if (state.view === "dashboard") renderDashboard(document.getElementById("view-root"));
            }
            toast(state.pomoMode === "focus" ? "⏰ 40 分钟专注已记录！请切换「回忆」模式闭眼提取 5 分钟" : "✨ 5 分钟提取结束，开启下一轮专注！");
            updatePomoUi();
          }
        }, 1000);
      }
      updatePomoUi();
    };
    document.getElementById("btn-pomo-reset").onclick = () => {
      clearInterval(state.pomoTimer); state.pomoTimer = null;
      state.pomoSec = state.pomoMode === "focus" ? 40 * 60 : 5 * 60;
      updatePomoUi();
    };
    updatePomoUi();
  }

  // ==================== 全局事件绑定与启动 ====================
  function bindGlobalEvents() {
    window.addEventListener("beforeunload", flushProgressBeacon);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushProgressBeacon();
    });

    // 主导航
    document.querySelectorAll(".nav-item, .mobile-tab").forEach((b) => {
      b.onclick = () => { state.wbDrillMode = false; if (b.dataset.view === "flashcards") state.fcCourseIds = null; if (b.dataset.view === "wrongbook") state.wbCourseIds = null; navigate(b.dataset.view); closeMobileSidebar(); };
    });
    document.getElementById("btn-toggle-semester").onclick = () => {
      state.courseScope = "core";
      renderSidebarCourses();
    };
    // 主题与字号（无缝重绘当前页面全部 Mermaid 图表，绝不丢失滚动或挖空状态！）
    document.querySelectorAll("[data-theme-btn]").forEach((b) => {
      b.onclick = async () => {
        state.progress.theme = b.dataset.themeBtn;
        applyThemeAndFont();
        saveProgress();
        await rerenderAllMermaidInDom();
      };
    });
    document.querySelectorAll("[data-font-btn]").forEach((b) => {
      b.onclick = () => {
        state.progress.font = b.dataset.fontBtn;
        applyThemeAndFont();
        saveProgress();
      };
    });

    // 移动端抽屉 + 底部主导航
    document.getElementById("btn-open-sidebar").onclick = openMobileSidebar;
    document.getElementById("btn-close-sidebar").onclick = closeMobileSidebar;
    document.getElementById("sidebar-scrim")?.addEventListener("click", closeMobileSidebar);

    // Spotlight
    document.getElementById("btn-open-search").onclick = openSpotlight;
    document.getElementById("btn-open-search-compact")?.addEventListener("click", openSpotlight);
    document.getElementById("search-modal").onclick = (e) => { if (e.target.id === "search-modal") closeSpotlight(); };
    document.getElementById("spotlight-input").oninput = (e) => renderSpotlightResults(e.target.value);
    document.querySelectorAll("[data-sf]").forEach((b) => {
      b.onclick = () => {
        state.sfKind = b.dataset.sf;
        document.querySelectorAll("[data-sf]").forEach((x) => x.classList.toggle("active", x === b));
        renderSpotlightResults(document.getElementById("spotlight-input").value);
      };
    });

    // Lightbox
    document.getElementById("lb-close").onclick = closeLightbox;
    document.getElementById("lb-zoom")?.addEventListener("click", () => setLightboxZoom(!state.lbZoomed));
    document.getElementById("lightbox-img")?.addEventListener("click", () => setLightboxZoom(!state.lbZoomed));
    document.getElementById("lightbox-modal").onclick = (e) => { if (e.target.id === "lightbox-modal") closeLightbox(); };
    document.getElementById("lb-prev").onclick = () => {
      if (state.lbIdx > 0) { state.lbIdx--; renderLightboxSlide(); }
    };
    document.getElementById("lb-next").onclick = () => {
      if (state.lbIdx + 1 < state.lbSlides.length) { state.lbIdx++; renderLightboxSlide(); }
    };

    // 备份与跨端同步对话框
    document.getElementById("btn-backup").onclick = () => {
      const desc = document.getElementById("backup-mode-desc");
      if (desc) {
        desc.textContent = state.backendSyncEnabled
          ? "当前为本地服务模式：打卡、闪卡、专训、模考与错题本正实时同步至本地磁盘 学习台/user_progress.json 及浏览器缓存。你也可以生成下方同步口令一键同步到手机/平板上的公网静态版。"
          : "当前为纯静态离线/公网模式：你的全部复习进度已自动持久保存在本机浏览器缓存中（支持断网 PWA 使用）。点击下方「生成并复制口令」即可通过微信一键迁移到电脑/手机/平板。";
      }
      document.getElementById("backup-modal").classList.remove("hidden");
    };
    document.getElementById("btn-close-backup").onclick = () => document.getElementById("backup-modal").classList.add("hidden");
    document.getElementById("backup-modal").onclick = (e) => { if (e.target.id === "backup-modal") e.target.classList.add("hidden"); };
    document.getElementById("btn-copy-sync-code")?.addEventListener("click", async () => {
      try {
        const code = encodeProgressSyncCode(state.progress);
        const inp = document.getElementById("sync-code-input");
        if (inp) { inp.value = code; inp.select(); }
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(code);
        toast("已生成并复制跨端同步口令！发送到另一台设备粘贴即可恢复进度");
      } catch (_) {
        toast("已生成同步口令，请手动全选文本框内容复制");
      }
    });
    document.getElementById("btn-apply-sync-code")?.addEventListener("click", () => {
      const inp = document.getElementById("sync-code-input");
      try {
        const obj = decodeProgressSyncCode(inp?.value || "");
        if (!obj || typeof obj !== "object") throw new Error("invalid");
        state.progress = normalizeProgress(obj);
        hydrateExamSchedule();
        applyThemeAndFont();
        saveProgress({ force: true });
        document.getElementById("backup-modal").classList.add("hidden");
        toast("已通过同步口令恢复全部复习进度！");
        navigate(state.view);
      } catch (_) {
        toast("同步口令格式无效，请完整复制 DSY1:... 口令后重试");
      }
    });
    document.getElementById("btn-export-json").onclick = () => {
      const blob = new Blob([JSON.stringify(state.progress, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `期末复习进度备份_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
    };
    document.getElementById("input-import-json").onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const obj = JSON.parse(await file.text());
        state.progress = normalizeProgress(obj);
        hydrateExamSchedule();
        applyThemeAndFont();
        saveProgress({ force: true });
        document.getElementById("backup-modal").classList.add("hidden");
        toast("已恢复学习进度！");
        navigate(state.view);
      } catch (_) {
        toast("JSON 格式无效，导入失败");
      }
    };
    document.getElementById("btn-reset-progress").onclick = () => {
      if (!confirm("确定清空全部打卡、闪卡进度、模考成绩与错题本吗？")) return;
      state.progress = defaultProgress();
      hydrateExamSchedule();
      state.examActive = null;
      applyThemeAndFont();
      saveProgress({ force: true });
      document.getElementById("backup-modal").classList.add("hidden");
      toast("已清空学习进度");
      navigate("dashboard");
    };

    // 全局键盘快捷键
    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openSpotlight();
        return;
      }
      if (e.key === "Escape") {
        closeSpotlight();
        closeLightbox();
        closeMobileSidebar();
        document.getElementById("backup-modal").classList.add("hidden");
        return;
      }
      // Spotlight ↑ / ↓ / Enter 完整键盘导航
      if (!document.getElementById("search-modal").classList.contains("hidden")) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          updateSpotlightFocus(state.sfFocusIdx + 1);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          updateSpotlightFocus(state.sfFocusIdx - 1);
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          triggerSpotlightItem(state.sfMatches[state.sfFocusIdx]);
          return;
        }
      }
      // 灯箱左右翻页 + Z 缩放
      if (!document.getElementById("lightbox-modal").classList.contains("hidden")) {
        if (e.key === "ArrowLeft") document.getElementById("lb-prev").click();
        else if (e.key === "ArrowRight") document.getElementById("lb-next").click();
        else if (e.key.toLowerCase() === "z") setLightboxZoom(!state.lbZoomed);
        return;
      }
      // 闪卡 & 错题重刷快捷键（非输入态）
      const tag = (document.activeElement?.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (state.view === "flashcards" && state.fcQueue[state.fcIdx]) {
        if (e.code === "Space") {
          e.preventDefault();
          if (!state.fcFlipped) {
            state.fcFlipped = true;
            renderFlashcards(document.getElementById("view-root"), { keepQueue: true });
          }
        } else if (state.fcFlipped && ["1", "2", "3", "4"].includes(e.key)) {
          rateCurrentCard(Number(e.key), document.getElementById("view-root"));
        }
      } else if (state.view === "wrongbook" && state.wbDrillMode && state.wbDrillQueue[state.wbDrillIdx]) {
        if (e.code === "Space") {
          e.preventDefault();
          if (!state.wbDrillFlipped) {
            state.wbDrillFlipped = true;
            renderWrongBookDrill(document.getElementById("view-root"));
          }
        } else if (state.wbDrillFlipped && e.key === "1") {
          handleWrongDrillAction("again", document.getElementById("view-root"));
        } else if (state.wbDrillFlipped && e.key === "2") {
          handleWrongDrillAction("master", document.getElementById("view-root"));
        }
      }
    });
  }

  async function boot() {
    await ensureProgressLib();
    state.progress = defaultProgress();
    loadLocalProgress();
    applyThemeAndFont();
    bindGlobalEvents();
    initPomodoro();

    // 注册离线 PWA Service Worker（GitHub Pages HTTPS 与 localhost 均生效）
    if ("serviceWorker" in navigator && (window.location.protocol === "https:" || isLocalhostHost())) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    const res = await fetch("./data/manifest.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`考程数据载入失败（HTTP ${res.status}）`);
    state.manifest = await res.json();
    state.coreCardSet = new Set(state.manifest.core_exam_card_ids || state.manifest.autumn_card_ids || []);
    state.autumnCardSet = new Set(state.manifest.autumn_card_ids || []);
    const slideTot = state.manifest.stats?.core_exam_slides || state.manifest.stats?.total_autumn_slides;
    const visTot = state.manifest.stats?.total_visual_posters || 0;
    const phEl = document.getElementById("search-placeholder-text");
    if (phEl && slideTot) {
      phEl.textContent = `🔍 搜索四科本源、复习点、习题${slideTot ? `或 ${slideTot.toLocaleString()} 页页图` : ""}...`;
    }

    await syncProgressFromServer();
    hydrateExamSchedule();
    applyThemeAndFont();

    const lastMeta = state.manifest.courses.find((c) => c.id === state.progress.lastCourse);
    if (lastMeta?.is_core_exam) {
      state.courseId = lastMeta.id;
    } else {
      const nearest = window.StudyDashboard.getNearestExam(state.manifest, state.progress);
      state.courseId = nearest?.course.id || getCoreExamCourses()[0]?.id || state.manifest.courses[0]?.id;
    }
    updateBadges();
    renderSidebarCourses();

    // 监听浏览器前进/后退
    window.addEventListener("hashchange", () => {
      const parsed = parseHashRoute();
      if (!parsed) return;
      suppressHashSync = true;
      navigate(parsed.view, { ...parsed.opts, skipHash: true }).finally(() => {
        suppressHashSync = false;
        syncUrlHash();
      });
    });

    const initial = parseHashRoute();
    if (initial) {
      await navigate(initial.view, { ...initial.opts });
      suppressHashSync = false;
      syncUrlHash();
    } else {
      await navigate("source", { skipHash: true });
    }
  }

  boot().catch((e) => {
    console.error(e);
    document.getElementById("view-root").innerHTML = `<div class="card"><h3>启动失败</h3><p class="muted">${escapeHtml(e.message)}</p></div>`;
  });
})();
