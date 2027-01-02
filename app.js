/* 道生一 · 资料 / 复习点 / 试题三板块学习台
 * 只使用本地静态数据；课程学习位置、复习记录与自测作答仅写入 localStorage。
 */
(() => {
  "use strict";

  const STORAGE_KEY = "daoshengyi_three_learning_views_v1";
  const RICH_TEXT_TIMEOUT_MS = 8000;
  const SOURCE_IMAGE_IDLE_GRACE_MS = 8000;
  const PUBLIC_SITE_URL = "https://shapetersonv1.github.io/xuexi-fuxi-site/";
  const NO_ANSWER_STATUSES = new Set([
    "textbook_question_no_published_answer",
    "no_fixed_answer",
  ]);
  const KIND_LABELS = {
    single: "单选",
    multi: "多选",
    judge: "判断",
    blank: "填空",
    subjective: "主观 / 问答",
    poll: "调研 · 无固定答案",
  };
  const COURSE_LABELS = {
    ai_env_innovation: "AI 环境工程创新",
    maogai_2023: "毛概",
    eia: "环境影响评价",
    water_pollution: "水污染控制工程",
    machine_learning: "机器学习",
    instrumental_analysis: "仪器分析",
    situation_policy_e: "形势与政策",
  };

  // 四科入口与首个资料分片是发布契约的一部分。先用这份最小目录启动请求，
  // 同时联网核对正式 manifest；不再让首屏内容等待一个串行的清单往返。
  const BOOTSTRAP_MANIFEST = {
    schema_version: 1,
    core_ids: ["ai_env_innovation", "maogai_2023", "eia", "water_pollution"],
    courses: [
      { course_id: "ai_env_innovation", first_material_chapter: { id: "ch00", url: "./data/materials/ai_env_innovation/ch00.json" } },
      { course_id: "maogai_2023", first_material_chapter: { id: "ch00", url: "./data/materials/maogai_2023/ch00.json" } },
      { course_id: "eia", first_material_chapter: { id: "topic_1e02971c", url: "./data/materials/eia/topic_1e02971c.json" } },
      { course_id: "water_pollution", first_material_chapter: { id: "ch09", url: "./data/materials/water_pollution/ch09.json" } },
    ],
  };

  const $ = (id) => document.getElementById(id);
  const dom = {
    root: $("view-root"),
    courseList: $("course-list"),
    topbarCourse: $("topbar-course"),
    status: $("connection-status"),
    releaseBadge: $("release-badge"),
    releaseEnvironment: $("release-environment"),
    releaseVersion: $("release-version"),
    publicLatestLink: $("public-latest-link"),
    menuButton: $("mobile-menu-button"),
    scrim: $("sidebar-scrim"),
    searchButton: $("search-button"),
    searchDialog: $("search-dialog"),
    searchClose: $("search-close"),
    searchInput: $("search-input"),
    searchScope: $("search-scope"),
    searchKind: $("search-kind"),
    searchStatus: $("search-status"),
    searchResults: $("search-results"),
    pageDialog: $("page-dialog"),
    pageDialogImage: $("page-dialog-image"),
    pageDialogClose: $("page-dialog-close"),
    toast: $("toast"),
  };

  function blankDict() {
    return Object.create(null);
  }

  function defaultProgress() {
    return {
      version: 1,
      updatedAt: "",
      lastHash: "",
      positions: blankDict(),
      reviewSeen: blankDict(),
      recalled: blankDict(),
      selftest: {
        answers: blankDict(),
        drafts: blankDict(),
        checks: blankDict(),
        saved: blankDict(),
        answerTimes: blankDict(),
        draftTimes: blankDict(),
      },
    };
  }

  function safeDict(value) {
    const result = blankDict();
    if (!value || typeof value !== "object" || Array.isArray(value)) return result;
    for (const [key, item] of Object.entries(value)) {
      if (key !== "__proto__" && key !== "constructor" && key !== "prototype") result[key] = item;
    }
    return result;
  }

  function loadProgress(input) {
    const fallback = defaultProgress();
    try {
      const raw = input === undefined ? JSON.parse(localStorage.getItem(STORAGE_KEY) || "null") : input;
      if (!raw || typeof raw !== "object") return fallback;
      fallback.updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt.slice(0, 80) : "";
      fallback.lastHash = typeof raw.lastHash === "string" ? raw.lastHash.slice(0, 4000) : "";
      fallback.positions = safeDict(raw.positions);
      fallback.reviewSeen = safeDict(raw.reviewSeen);
      fallback.recalled = safeDict(raw.recalled);
      fallback.selftest.answers = safeDict(raw.selftest?.answers);
      fallback.selftest.drafts = safeDict(raw.selftest?.drafts);
      fallback.selftest.checks = safeDict(raw.selftest?.checks);
      fallback.selftest.saved = safeDict(raw.selftest?.saved);
      fallback.selftest.answerTimes = safeDict(raw.selftest?.answerTimes);
      fallback.selftest.draftTimes = safeDict(raw.selftest?.draftTimes);
      return fallback;
    } catch (_) {
      return fallback;
    }
  }

  const state = {
    manifest: BOOTSTRAP_MANIFEST,
    cache: {
      learn: new Map(),
      materialIndexes: new Map(),
      materialChapters: new Map(),
      selfIndexes: new Map(),
      selfChapters: new Map(),
      search: new Map(),
    },
    courseData: new Map(),
    route: null,
    renderVersion: 0,
    progress: loadProgress(),
    searchVersion: 0,
    searchTimer: 0,
    searchVisibleResults: [],
    selfRevealed: new Set(),
    loopStore: null,
    loopConfig: null,
    currentSelfTest: null,
    selfTestData: null,
    mermaidPromise: null,
    richTextPromise: null,
    offlineWorkerScheduled: false,
    toastTimer: 0,
  };

  function saveProgress(options) {
    try {
      state.progress.updatedAt = new Date().toISOString();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.progress));
      if (!options || options.sync !== false) state.loopStore?.queueSync();
    } catch (_) {
      // 隐私模式或存储配额不足时仍可学习，不将作答转传 anywhere。
    }
  }

  function text(value, fallback = "") {
    return value === null || value === undefined ? fallback : String(value);
  }

  function escapeHtml(value) {
    return text(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[char]);
  }

  function list(value) {
    return Array.isArray(value) ? value : [];
  }

  function plainSnippet(value, limit = 110) {
    const normalized = text(value)
      .replace(/[*_`#>\\$]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    return normalized.length > limit ? `${normalized.slice(0, limit)}…` : normalized;
  }

  function validId(value) {
    return /^[A-Za-z0-9_-]+$/.test(text(value));
  }

  function toast(message) {
    if (!dom.toast) return;
    clearTimeout(state.toastTimer);
    dom.toast.textContent = text(message);
    dom.toast.classList.add("visible");
    state.toastTimer = window.setTimeout(() => dom.toast.classList.remove("visible"), 2800);
  }

  function localResourceUrl(raw) {
    if (typeof raw !== "string" || !raw.trim() || /[\u0000-\u001f]/.test(raw)) return "";
    try {
      const url = new URL(raw, document.baseURI);
      if (!["http:", "https:", "file:"].includes(url.protocol)) return "";
      if (url.origin !== window.location.origin) return "";
      return url.href;
    } catch (_) {
      return "";
    }
  }

  function safeLinkUrl(raw) {
    if (typeof raw !== "string" || !raw.trim() || /[\u0000-\u001f]/.test(raw)) return "";
    try {
      const url = new URL(raw, document.baseURI);
      if (["http:", "https:"].includes(url.protocol)) return url.href;
      if (url.protocol === "mailto:") return url.href;
      if (url.protocol === "file:" && url.origin === window.location.origin) return url.href;
      return "";
    } catch (_) {
      return "";
    }
  }

  function safeDataFile(raw, courseId, section) {
    if (!validId(courseId) || !["materials", "selftest"].includes(section)) {
      throw new Error("数据路径无效");
    }
    const base = new URL(`./data/${section}/${encodeURIComponent(courseId)}/`, document.baseURI);
    const url = new URL(text(raw), document.baseURI);
    if (url.origin !== base.origin || !url.href.startsWith(base.href) || !url.pathname.endsWith(".json")) {
      throw new Error("数据文件越出课程目录，已拒绝加载");
    }
    return url.href;
  }

  async function fetchJson(url) {
    const response = await fetch(url, { cache: "no-cache", credentials: "same-origin" });
    if (!response.ok) throw new Error(`学习数据加载失败（${response.status}）`);
    return response.json();
  }

  function cached(map, key, loader) {
    if (map.has(key)) return map.get(key);
    const promise = Promise.resolve().then(loader).catch((error) => {
      map.delete(key);
      throw error;
    });
    map.set(key, promise);
    return promise;
  }

  function manifestReports() {
    return list(state.manifest?.courses).filter((item) => validId(item?.course_id));
  }

  function courseIds() {
    return manifestReports().map((item) => item.course_id);
  }

  function coreIds() {
    const available = new Set(courseIds());
    const core = list(state.manifest?.core_ids).filter((id) => available.has(id));
    return core.length ? core : courseIds().slice(0, 4);
  }

  function isKnownCourse(courseId) {
    return courseIds().includes(courseId);
  }

  function defaultCourseId() {
    return coreIds()[0] || courseIds()[0] || "";
  }

  function manifestCourse(courseId) {
    return manifestReports().find((item) => item.course_id === courseId) || null;
  }

  function safeLearnDataFile(raw, courseId) {
    if (!validId(courseId) || !manifestCourse(courseId)) throw new Error("课程数据路径无效");
    const base = new URL("./data/learn/", document.baseURI);
    const url = new URL(text(raw), document.baseURI);
    if (url.origin !== base.origin || !url.href.startsWith(base.href) || !url.pathname.endsWith(".json")) {
      throw new Error("课程文件越出学习数据目录，已拒绝加载");
    }
    return url.href;
  }

  async function loadLearn(courseId) {
    if (!isKnownCourse(courseId)) throw new Error("课程不在学习清单中");
    return cached(state.cache.learn, courseId, async () => {
      // 新 manifest 直接声明 URL；旧 manifest 只回退到既有课程索引位置。
      const raw = manifestCourse(courseId)?.learn_url || `./data/learn/${encodeURIComponent(courseId)}.json`;
      const data = await fetchJson(safeLearnDataFile(raw, courseId));
      if (data?.course?.id !== courseId) throw new Error("课程数据标识不一致");
      state.courseData.set(courseId, data);
      renderCourseList();
      return data;
    });
  }

  async function loadMaterialIndex(courseId) {
    if (!isKnownCourse(courseId)) throw new Error("课程不在学习清单中");
    return cached(state.cache.materialIndexes, courseId, async () => {
      // 索引不等待 learn；chapter URL 仍只能来自这份真实索引，不能预猜文档。
      const raw = manifestCourse(courseId)?.materials_url || `./data/materials/${encodeURIComponent(courseId)}/index.json`;
      const data = await fetchJson(safeDataFile(raw, courseId, "materials"));
      if (data?.course_id !== courseId) throw new Error("资料索引与课程不匹配");
      return data;
    });
  }

  async function loadMaterialChapter(courseId, chapterMeta) {
    const key = `${courseId}/${chapterMeta.id}`;
    return cached(state.cache.materialChapters, key, async () => {
      const data = await fetchJson(safeDataFile(chapterMeta.url, courseId, "materials"));
      if (data?.course_id !== courseId || !Array.isArray(data?.docs)) {
        throw new Error("资料章节结构不完整");
      }
      return data;
    });
  }

  async function loadSelfIndex(courseId) {
    if (!isKnownCourse(courseId)) throw new Error("课程不在学习清单中");
    return cached(state.cache.selfIndexes, courseId, async () => {
      const raw = manifestCourse(courseId)?.selftest_url || `./data/selftest/${encodeURIComponent(courseId)}/index.json`;
      const data = await fetchJson(safeDataFile(raw, courseId, "selftest"));
      if (data?.course_id !== courseId) throw new Error("自测索引与课程不匹配");
      return data;
    });
  }

  async function loadSelfChapter(courseId, set, chapterMeta) {
    const mode = text(set.mode || set.id);
    const key = `${courseId}/${mode}/${chapterMeta.id}`;
    return cached(state.cache.selfChapters, key, async () => {
      const data = await fetchJson(safeDataFile(chapterMeta.url, courseId, "selftest"));
      if (data?.course_id !== courseId || !Array.isArray(data?.questions)) {
        throw new Error("自测章节结构不完整");
      }
      return data;
    });
  }

  function loadSearchShard(courseId) {
    if (!isKnownCourse(courseId)) return Promise.resolve([]);
    return cached(state.cache.search, courseId, async () => {
      const data = await fetchJson(`./data/search/${encodeURIComponent(courseId)}.json`);
      return Array.isArray(data) ? data : [];
    });
  }

  function courseLabel(courseId) {
    const loaded = state.courseData.get(courseId)?.course;
    return text(loaded?.short_name || loaded?.name || COURSE_LABELS[courseId] || courseId);
  }

  function renderCourseList() {
    if (!state.manifest || !dom.courseList) return;
    const current = state.route?.courseId;
    const cores = coreIds();
    const button = (id) => {
      const report = manifestReports().find((item) => item.course_id === id) || {};
      const detail = `${report.review_points || 0} 个复习点 · ${report.lesson_questions || 0} 个精讲例题`;
      return `<button type="button" class="course-button ${id === current ? "active" : ""}" data-course-id="${escapeHtml(id)}" aria-pressed="${id === current}">${escapeHtml(courseLabel(id))}<small>${escapeHtml(detail)}</small></button>`;
    };
    // 当前交付只保留四门核心课程；辅助课程资料不再形成入口或公网负担。
    dom.courseList.innerHTML = cores.map(button).join("");
  }

  function updateConnectionStatus() {
    if (!dom.status) return;
    const offline = navigator.onLine === false;
    const persistence = state.loopStore?.server?.available ? "本机磁盘合并" : "仅本浏览器记录";
    dom.status.textContent = state.manifest
      ? `${offline ? "当前离线 · " : ""}${persistence} · 不发送到公网`
      : "正在准备学习数据";
    document.querySelector(".status-dot")?.classList.toggle("offline", offline);
    const boundaryStatus = document.querySelector(".loop-boundary span");
    if (boundaryStatus && state.loopStore) boundaryStatus.textContent = state.loopStore.server.status;
  }

  function isOfficialPublicSite() {
    const expected = new URL(PUBLIC_SITE_URL);
    return window.location.origin === expected.origin && window.location.pathname.startsWith(expected.pathname);
  }

  function updateReleaseBadge(release = null, unavailable = false) {
    if (!dom.releaseBadge) return;
    const official = isOfficialPublicSite();
    dom.releaseBadge.classList.toggle("local", !official);
    dom.releaseBadge.classList.toggle("official", official);
    if (dom.publicLatestLink) dom.publicLatestLink.hidden = official;
    if (!official) {
      dom.releaseEnvironment.textContent = "本地预览 · 可能不是最新版";
      dom.releaseVersion.textContent = "四科新版与完整 PDF 入口请使用公网地址";
      dom.releaseBadge.title = `公网最新版：${PUBLIC_SITE_URL}`;
      return;
    }
    dom.releaseEnvironment.textContent = "公网正式版 · 四科学习台";
    const releaseId = /^[0-9a-f]{64}$/.test(text(release?.release_id)) ? release.release_id : "";
    const created = /^\d{4}-\d{2}-\d{2}/.test(text(release?.created_at)) ? release.created_at.slice(0, 10) : "";
    dom.releaseVersion.textContent = releaseId
      ? `内容版本 ${releaseId.slice(0, 8)}${created ? ` · ${created}` : ""}`
      : unavailable ? "版本号暂不可用 · 学习内容不受影响" : "正在核对本次内容版本";
    dom.releaseBadge.title = releaseId ? `Release ID：${releaseId}` : PUBLIC_SITE_URL;
  }

  async function loadReleaseVersion() {
    // 本地验收副本不请求 release.json，避免用缺失的可选元数据制造 404。
    if (!isOfficialPublicSite()) return;
    try {
      updateReleaseBadge(await fetchJson("./release.json"));
    } catch (_) {
      updateReleaseBadge(null, true);
    }
  }

  function closeSidebar() {
    document.body.classList.remove("sidebar-open");
    dom.menuButton?.setAttribute("aria-expanded", "false");
    if (dom.scrim) dom.scrim.hidden = true;
  }

  function updateNavigation(route) {
    document.querySelectorAll("[data-view]").forEach((button) => {
      const active = button.dataset.view === route.view;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    const viewNames = { dashboard: "复习", source: "资料", review: "复习地图", practice: "实战", wrongbook: "错题再测", session: "限时训练" };
    const course = route.courseId ? courseLabel(route.courseId) : "四科学习控制";
    dom.topbarCourse.textContent = `${course} · ${viewNames[route.view] || "学习"}`;
    renderCourseList();
  }

  function decodePart(part) {
    try {
      const value = decodeURIComponent(part);
      return /[\u0000-\u001f]/.test(value) ? "" : value;
    } catch (_) {
      return "";
    }
  }

  function selfModeAlias(mode) {
    const value = text(mode);
    return value === "mock_timed" ? "mock_practice" : value;
  }

  function homeRoute(courseId = defaultCourseId()) {
    // 首屏是双向行动控制层，而不是按课程串行打开资料或固定题集。
    return defaultRoute("dashboard", courseId);
  }

  function parseHash(hash = window.location.hash) {
    const raw = text(hash).replace(/^#\/?/, "").trim();
    if (!raw) return null;
    const parts = raw.split("/").map(decodePart);
    const view = parts[0];
    const courseId = parts[1] || "";
    if (view === "dashboard") return { view, courseId: "" };
    // 错题不再占据第四主入口；旧书签统一进入试题板块内的回练筛选。
    if (view === "wrongbook") return { view: "practice", courseId: courseId || defaultCourseId(), practiceMode: "wrongbook" };
    if (view === "session") {
      const sessionKind = parts[1] || "";
      if (!["diagnostic", "mock", "retest"].includes(sessionKind)) return null;
      return { view, sessionKind, courseId: parts[2] || "" };
    }
    if (!["source", "review", "practice"].includes(view)) return null;

    if (view === "source") {
      const route = { view, courseId, chapterId: "", docKey: "", page: null, pointId: "", evidenceId: "", legacyChapter: "", legacyOrdinal: false };
      if (parts[2] === "chapter") {
        route.chapterId = parts[3] || "";
        if (parts[4] === "doc") route.docKey = parts[5] || "";
        if (parts[6] === "page") route.page = Number(parts[7]);
      } else if (parts[2] === "doc") {
        // 兼容 #source/course/doc/docKey/page/n。
        route.docKey = parts[3] || "";
        if (parts[4] === "page") {
          route.page = Number(parts[5]);
          route.legacyOrdinal = true;
        }
      } else if (parts[2] === "page") {
        // 兼容旧应用的 #source/course/page/ch/n/doc/docKey。
        route.legacyChapter = parts[3] || "";
        route.page = Number(parts[4]);
        if (parts[5] === "doc") route.docKey = parts[6] || "";
      }
      if (!Number.isInteger(route.page) || route.page < 1) route.page = null;
      const pointAt = parts.indexOf("point", 6);
      const evidenceAt = parts.indexOf("evidence", 6);
      if (pointAt >= 0) route.pointId = parts[pointAt + 1] || "";
      if (evidenceAt >= 0) route.evidenceId = parts[evidenceAt + 1] || "";
      return route;
    }

    if (view === "review") {
      const queued = parts[2] === "queue";
      return {
        view,
        courseId,
        pointId: queued ? parts[4] || "" : parts[2] === "point" ? parts[3] || "" : "",
        recall: parts[2] === "recall",
        reviewQueue: queued ? parts[3] || "" : "",
      };
    }

    if (parts[2] === "wrongbook") {
      return { view, courseId, practiceMode: "wrongbook" };
    }
    if (parts[2] === "self") {
      return {
        view,
        courseId,
        practiceMode: "self",
        selfMode: selfModeAlias(parts[3], courseId),
        chapterId: parts[4] || "",
        questionId: parts[5] || "",
      };
    }
    if (parts[2] === "types") {
      // 仅显式旧精讲书签保留答案直显；普通试题入口永远先作答。
      return {
        view,
        courseId,
        practiceMode: "types",
        typeId: parts[3] || "",
        questionId: parts[4] || "",
      };
    }
    if (!parts[2]) return { view, courseId, practiceMode: "self", selfMode: "", chapterId: "", questionId: "" };
    // 旧 practice mode 不再打开计时或整卷界面，只定位到同源自测。
    if (["mock_timed", "mock_practice", "drill", "quiz_bank"].includes(parts[2])) {
      return {
        view,
        courseId,
        practiceMode: "self",
        selfMode: "core",
        chapterId: "",
        questionId: parts[3] || "",
      };
    }
    return { view, courseId, practiceMode: "self", selfMode: "", chapterId: "", questionId: "" };
  }

  function routeHash(route) {
    const course = encodeURIComponent(route.courseId || defaultCourseId());
    if (route.view === "dashboard") return "#dashboard";
    if (route.view === "wrongbook") return `#practice/${course}/wrongbook`;
    if (route.view === "session") return `#session/${encodeURIComponent(route.sessionKind || "diagnostic")}/${course}`;
    if (route.view === "review") {
      if (route.reviewQueue) return `#review/${course}/queue/${encodeURIComponent(route.reviewQueue)}${route.pointId ? `/${encodeURIComponent(route.pointId)}` : ""}`;
      return `#review/${course}${route.pointId ? `/point/${encodeURIComponent(route.pointId)}` : ""}`;
    }
    if (route.view === "practice") {
      if (route.practiceMode === "wrongbook") return `#practice/${course}/wrongbook`;
      if (route.practiceMode === "self") {
        let hash = `#practice/${course}/self`;
        if (route.selfMode) hash += `/${encodeURIComponent(selfModeAlias(route.selfMode, route.courseId))}`;
        if (route.chapterId) hash += `/${encodeURIComponent(route.chapterId)}`;
        if (route.questionId) hash += `/${encodeURIComponent(route.questionId)}`;
        return hash;
      }
      let hash = `#practice/${course}/types`;
      if (route.typeId) hash += `/${encodeURIComponent(route.typeId)}`;
      if (route.questionId) hash += `/${encodeURIComponent(route.questionId)}`;
      return hash;
    }
    let hash = `#source/${course}`;
    if (route.chapterId) hash += `/chapter/${encodeURIComponent(route.chapterId)}`;
    if (route.docKey) hash += `/doc/${encodeURIComponent(route.docKey)}`;
    if (route.page) hash += `/page/${encodeURIComponent(route.page)}`;
    if (route.pointId) hash += `/point/${encodeURIComponent(route.pointId)}`;
    if (route.evidenceId) hash += `/evidence/${encodeURIComponent(route.evidenceId)}`;
    return hash;
  }

  function defaultRoute(view, courseId = defaultCourseId()) {
    if (view === "dashboard") return { view, courseId: "" };
    if (view === "wrongbook") return { view: "practice", courseId, practiceMode: "wrongbook" };
    if (view === "review") return { view, courseId, pointId: "" };
    // 试题主入口先作答；直接显示答案的题型精讲只作为显式辅助视图。
    if (view === "practice") return { view, courseId, practiceMode: "self", selfMode: "", chapterId: "", questionId: "" };
    return { view: "source", courseId, chapterId: "", docKey: "", page: null };
  }

  function go(routeOrHash) {
    const hash = typeof routeOrHash === "string" ? routeOrHash : routeHash(routeOrHash);
    closeSidebar();
    if (window.location.hash === hash) renderCurrentRoute();
    else window.location.hash = hash;
  }

  function goView(view) {
    const courseId = state.route?.courseId || defaultCourseId();
    if (["dashboard", "wrongbook"].includes(view)) {
      go(defaultRoute(view, courseId));
      return;
    }
    const positionKey = view === "practice" ? "self" : view;
    const savedPosition = state.progress.positions[courseId]?.[positionKey]
      || (view === "practice" ? state.progress.positions[courseId]?.practice : "");
    const remembered = parseHash(savedPosition || "");
    if (remembered?.view === view && remembered.courseId === courseId
        && (view !== "practice" || (remembered.practiceMode === "self" && ["", "core"].includes(text(remembered.selfMode))))) {
      go(remembered);
      return;
    }
    go(defaultRoute(view, courseId));
  }

  function goCourse(courseId) {
    if (!isKnownCourse(courseId)) return;
    const current = state.route || defaultRoute("source", courseId);
    if (current.view === "dashboard") {
      go({ view: "review", courseId, pointId: "", reviewQueue: "smart" });
      return;
    }
    const positionKey = current.practiceMode === "self" ? "self" : current.practiceMode === "wrongbook" ? "wrongbook" : current.view;
    const remembered = parseHash(state.progress.positions[courseId]?.[positionKey] || "");
    if (remembered?.courseId === courseId && remembered.view === current.view
        && (current.view !== "practice" || current.practiceMode !== "self" || ["", "core"].includes(text(remembered.selfMode)))) {
      go(remembered);
      return;
    }
    if (current.view === "practice" && current.practiceMode === "self") {
      go({ view: "practice", courseId, practiceMode: "self", selfMode: "", chapterId: "", questionId: "" });
    } else if (current.view === "practice" && current.practiceMode === "wrongbook") {
      go({ view: "practice", courseId, practiceMode: "wrongbook" });
    } else {
      go(defaultRoute(current.view, courseId));
    }
  }

  function commitRoute(route) {
    state.route = route;
    const hash = routeHash(route);
    if (window.location.hash !== hash) window.history.replaceState(null, "", hash);
    state.progress.lastHash = hash;
    if (route.courseId) {
      const positions = safeDict(state.progress.positions[route.courseId]);
      const key = route.view === "practice" ? (route.practiceMode === "self" ? "self" : route.practiceMode === "wrongbook" ? "wrongbook" : "practice") : route.view;
      positions[key] = hash;
      state.progress.positions[route.courseId] = positions;
    }
    saveProgress();
    updateNavigation(route);
  }

  function showLoading(message = "正在打开当前学习内容…") {
    dom.root.innerHTML = `<div class="loading-state">${escapeHtml(message)}</div>`;
  }

  function renderError(error) {
    dom.root.innerHTML = `<div class="error-state"><h2>暂时无法打开这部分内容</h2><p>${escapeHtml(error?.message || "学习数据读取失败")}</p><button type="button" class="btn-secondary" id="retry-view">重试当前内容</button></div>`;
    $("retry-view")?.addEventListener("click", () => {
      if (state.manifest) renderCurrentRoute();
      else window.location.reload();
    });
  }

  function loopContext() {
    return {
      state: () => state,
      manifestCourse,
      coreIds,
      escapeHtml,
      toast,
      refresh: () => renderCurrentRoute({ quiet: true }),
      loadSelfTestIndex: loadSelfIndex,
      loadSelfTest: async (courseId, setMode, chapterId) => {
        const index = await loadSelfIndex(courseId);
        const set = list(index.sets).find((item) => text(item.mode || item.id) === text(setMode));
        if (!set) throw new Error("原题集已不在当前发布清单中");
        const chapterMeta = list(set.chapters).find((item) => item.id === chapterId);
        if (!chapterMeta) throw new Error("原题章节已不在当前发布清单中");
        return loadSelfChapter(courseId, set, chapterMeta);
      },
      sourceRef: primarySourceRef,
      evidenceRoute: async (courseId, ref) => {
        const route = await resolveEvidenceRoute(courseId, ref);
        if (!route) throw new Error("没有找到可靠匹配的资料物理页");
        return routeHash(route);
      },
      // 填空题可能存在多个等价表述；没有课程专用判定器时不冒充自动评分。
      gradeBlank: () => null,
    };
  }

  async function renderCurrentRoute(options = {}) {
    if (!state.manifest || !state.loopStore || !window.StudyLoopUI) return;
    const version = ++state.renderVersion;
    let route = parseHash() || homeRoute(defaultCourseId());
    const courseRequired = !["dashboard", "wrongbook"].includes(route.view);
    if (courseRequired && !isKnownCourse(route.courseId)) {
      route = defaultRoute(route.view, defaultCourseId());
      window.history.replaceState(null, "", routeHash(route));
    }
    state.route = route;
    updateNavigation(route);
    if (!options.quiet) showLoading(route.view === "source" ? "正在加载当前资料页…" : "正在打开当前学习内容…");
    try {
      const needsRichText = !["source", "dashboard", "wrongbook", "session"].includes(route.view);
      const richText = needsRichText ? loadRichText().catch((error) => {
        console.warn("富文本引擎加载失败，保留安全纯文本", error);
        return false;
      }) : Promise.resolve(false);
      let learn;
      // 资料/自测索引不依赖 learn 内容，启动即并行请求；章节 URL 仍只取自真实索引。
      if (route.view === "source") {
        [learn] = await Promise.all([loadLearn(route.courseId), loadMaterialIndex(route.courseId)]);
      } else if (route.view === "practice" && route.practiceMode === "self") {
        [learn] = await Promise.all([loadLearn(route.courseId), loadSelfIndex(route.courseId), richText]);
      } else if (["source", "review", "practice"].includes(route.view)) {
        [learn] = await Promise.all([loadLearn(route.courseId), richText]);
      }
      if (version !== state.renderVersion) return;
      let canonical;
      if (route.view === "dashboard") {
        dom.root.innerHTML = window.StudyLoopUI.renderDashboard();
        canonical = route;
      } else if (route.view === "practice" && route.practiceMode === "wrongbook") {
        canonical = renderPracticeWrongbook(route);
      } else if (route.view === "session") {
        dom.root.innerHTML = window.StudyLoopUI.renderSession(route);
        canonical = route;
      }
      else if (route.view === "source") canonical = await renderSource(route, learn, version);
      else if (route.view === "review") canonical = renderReview(route, learn);
      else if (route.practiceMode === "self") canonical = await renderSelfTest(route, learn, version);
      else canonical = renderPracticeTypes(route, learn);
      if (version !== state.renderVersion || !canonical) return;
      commitRoute(canonical);
      window.StudyLoopUI.afterRender(canonical);
      void scheduleOfflineWorkerAfterFirstContent(canonical);
      if (route.recall) {
        $("review-article")?.classList.add("teach-hidden");
        const recallButton = $("recall-toggle");
        if (recallButton) {
          recallButton.textContent = "显示讲解，核对自忆";
          recallButton.setAttribute("aria-pressed", "true");
        }
      }
    } catch (error) {
      if (version === state.renderVersion) renderError(error);
    }
  }

  // ------------------------------ 安全富文本 ------------------------------

  const ALLOWED_TAGS = new Set([
    "P", "BR", "STRONG", "EM", "DEL", "UL", "OL", "LI", "BLOCKQUOTE", "CODE", "PRE",
    "H1", "H2", "H3", "H4", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "A", "IMG",
    "HR", "SUP", "SUB",
  ]);
  const BLOCKED_TAGS = new Set([
    "SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "LINK", "META", "BASE", "FORM",
    "INPUT", "BUTTON", "TEXTAREA", "SELECT", "OPTION", "SVG", "MATH", "VIDEO", "AUDIO",
  ]);

  function sanitizeHtml(html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_COMMENT);
    const comments = [];
    while (walker.nextNode()) comments.push(walker.currentNode);
    comments.forEach((node) => node.remove());

    const elements = Array.from(template.content.querySelectorAll("*")).reverse();
    for (const element of elements) {
      const tag = element.tagName;
      if (BLOCKED_TAGS.has(tag)) {
        element.remove();
        continue;
      }
      if (!ALLOWED_TAGS.has(tag)) {
        element.replaceWith(...Array.from(element.childNodes));
        continue;
      }
      for (const attribute of Array.from(element.attributes)) {
        const name = attribute.name.toLowerCase();
        if (tag === "A" && name === "href") {
          const safe = safeLinkUrl(attribute.value);
          if (safe) element.setAttribute("href", safe);
          else element.removeAttribute("href");
        } else if (tag === "IMG" && name === "src") {
          const safe = localResourceUrl(attribute.value);
          if (safe) element.setAttribute("src", safe);
          else element.removeAttribute("src");
        } else if (tag === "IMG" && name === "alt") {
          element.setAttribute("alt", attribute.value.slice(0, 500));
        } else if (tag === "CODE" && name === "class" && attribute.value === "language-mermaid") {
          // 仅保留 Mermaid 识别所需类名，其余 class/style/event 一律移除。
        } else if (["TD", "TH"].includes(tag) && ["colspan", "rowspan"].includes(name) && /^\d{1,2}$/.test(attribute.value)) {
          // 表格的有限结构属性可以保留。
        } else {
          element.removeAttribute(attribute.name);
        }
      }
      if (tag === "IMG" && !element.getAttribute("src")) element.remove();
      if (tag === "A") {
        const href = element.getAttribute("href") || "";
        if (href && !href.startsWith("#")) {
          element.setAttribute("target", "_blank");
          element.setAttribute("rel", "noopener noreferrer");
        }
      }
      if (tag === "IMG") {
        element.setAttribute("loading", "lazy");
        element.setAttribute("decoding", "async");
      }
    }
    return template.content;
  }

  function loadScript(url, globalName) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (error) reject(error);
        else resolve(window[globalName]);
      };
      const timer = window.setTimeout(() => {
        script.remove();
        finish(new Error(`脚本加载超时：${url}`));
      }, 20000);
      script.src = url;
      script.async = true;
      script.dataset.richTextLoader = globalName;
      script.onload = () => finish(window[globalName] ? null : new Error(`脚本未提供预期能力：${globalName}`));
      script.onerror = () => {
        script.remove();
        finish(new Error(`脚本加载失败：${url}`));
      };
      document.head.appendChild(script);
    });
  }

  function loadRichText() {
    if (window.marked?.parse && window.renderMathInElement) return Promise.resolve(true);
    if (state.richTextPromise) return state.richTextPromise;
    if (!document.querySelector('link[data-rich-text-style="katex"]')) {
      const style = document.createElement("link");
      style.rel = "stylesheet";
      style.href = "./vendor/katex/katex.min.css";
      style.dataset.richTextStyle = "katex";
      document.head.appendChild(style);
    }
    state.richTextPromise = (async () => {
      const marked = loadScript("./vendor/marked.min.js", "marked");
      const katex = loadScript("./vendor/katex/katex.min.js", "katex");
      const autoRender = katex.then(() => loadScript("./vendor/katex/auto-render.min.js", "renderMathInElement"));
      await Promise.all([marked, autoRender]);
      if (!window.marked?.parse || !window.renderMathInElement) throw new Error("富文本引擎能力不完整");
      return true;
    })().catch((error) => {
      state.richTextPromise = null;
      throw error;
    });
    return state.richTextPromise;
  }

  function loadMermaid() {
    if (window.mermaid) return Promise.resolve(window.mermaid);
    if (state.mermaidPromise) return state.mermaidPromise;
    state.mermaidPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "./vendor/mermaid.min.js";
      script.async = true;
      script.dataset.mermaidLoader = "1";
      script.onload = () => window.mermaid ? resolve(window.mermaid) : reject(new Error("Mermaid 初始化失败"));
      script.onerror = () => reject(new Error("Mermaid 加载失败"));
      document.head.appendChild(script);
    }).catch((error) => {
      state.mermaidPromise = null;
      throw error;
    });
    return state.mermaidPromise;
  }

  async function enhanceRichContent(container) {
    if (!container.isConnected) return;
    if (window.renderMathInElement) {
      try {
        window.renderMathInElement(container, {
          delimiters: [
            { left: "$$", right: "$$", display: true },
            { left: "$", right: "$", display: false },
            { left: "\\(", right: "\\)", display: false },
            { left: "\\[", right: "\\]", display: true },
          ],
          ignoredClasses: ["mermaid"],
          throwOnError: false,
          strict: false,
        });
      } catch (error) {
        console.warn("KaTeX rendering warning", error);
      }
    }
    const diagrams = [];
    for (const code of Array.from(container.querySelectorAll("code.language-mermaid"))) {
      const diagram = document.createElement("div");
      diagram.className = "mermaid";
      diagram.textContent = code.textContent || "";
      code.closest("pre")?.replaceWith(diagram);
      diagrams.push(diagram);
    }
    // 没有真实 Mermaid 代码块时不创建 script，也不产生对应请求。
    if (!diagrams.length) return;
    try {
      const mermaid = await loadMermaid();
      if (!container.isConnected) return;
      mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral" });
      await mermaid.run({ nodes: diagrams.filter((node) => node.isConnected) });
    } catch (error) {
      console.warn("Mermaid rendering warning", error);
    }
  }

  function setMarkdown(element, markdown) {
    if (!element) return;
    const source = text(markdown);
    if (!source.trim()) {
      element.textContent = "当前数据未提供这部分内容。";
      return;
    }
    if (window.marked?.parse) {
      const html = window.marked.parse(source, { gfm: true, breaks: false });
      element.replaceChildren(sanitizeHtml(html));
    } else {
      element.textContent = source;
    }
    void enhanceRichContent(element);
  }

  function setMarkdownMany(root, selector, values) {
    const elements = root.querySelectorAll(selector);
    values.forEach((value, index) => setMarkdown(elements[index], value));
  }

  // ------------------------------ 资料 ------------------------------

  function docKeys(doc, meta = {}) {
    return new Set([
      doc?.doc_key, doc?.pdf_name, doc?.rel_dir, doc?.label,
      meta?.doc_key, meta?.file_name, meta?.title,
    ].filter((value) => value !== null && value !== undefined && value !== "").map(String));
  }

  function normalizedDocName(value) {
    return text(value).replace(/\.pdf$/i, "").replace(/^\d{3}-/, "").trim();
  }

  function docTailSignature(value) {
    const parts = normalizedDocName(value).split("-");
    return parts.length >= 2 ? parts.slice(-2).join("-").trim() : "";
  }

  function docMatchStrength(hint, doc, meta = {}) {
    const keys = docKeys(doc, meta);
    const rawHint = text(hint);
    if (keys.has(rawHint)) return 3;
    const normalizedHint = normalizedDocName(rawHint);
    const tail = docTailSignature(rawHint);
    let strength = 0;
    for (const key of keys) {
      const candidate = normalizedDocName(key);
      if (normalizedHint.length >= 8 && candidate.length >= 8
        && (normalizedHint === candidate || normalizedHint.endsWith(candidate) || candidate.endsWith(normalizedHint)
          || normalizedHint.startsWith(candidate) || candidate.startsWith(normalizedHint))) {
        strength = Math.max(strength, 2);
      }
      const candidateTail = docTailSignature(key);
      if (tail.length >= 8 && (tail.match(/[\u4e00-\u9fff]/g) || []).length >= 4 && tail === candidateTail) {
        strength = Math.max(strength, 1);
      }
    }
    return strength;
  }

  function docIdentity(doc, meta = {}) {
    return text(doc?.doc_key || meta?.doc_key || doc?.rel_dir || doc?.pdf_name || meta?.file_name || doc?.label || meta?.title || "document");
  }

  function docTitle(doc, meta = {}) {
    return text(meta?.title || doc?.label || doc?.doc_key || doc?.pdf_name || doc?.rel_dir || "课程资料");
  }

  function metaMatchesDoc(metaDoc, docKey) {
    return !docKey || docKeys({}, metaDoc).has(text(docKey));
  }

  function findPage(doc, physicalPage, legacyOrdinal = false) {
    const pages = list(doc?.pages);
    let page = pages.find((item) => Number(item?.index) === Number(physicalPage));
    if (!page && legacyOrdinal && Number.isInteger(Number(physicalPage))) {
      page = pages[Number(physicalPage) - 1];
    }
    return page || null;
  }

  async function resolveSource(route) {
    const index = await loadMaterialIndex(route.courseId);
    const chapters = list(index.chapters);
    if (!chapters.length) return { index, chapterMeta: null, chapter: null, doc: null, docMeta: null, page: null };

    let chapterMeta = chapters.find((item) => item.id === route.chapterId);
    if (!chapterMeta && route.legacyChapter && route.legacyChapter !== "all") {
      const numeric = Number(route.legacyChapter);
      chapterMeta = chapters.find((item) => item.id === route.legacyChapter)
        || (Number.isInteger(numeric) ? chapters[numeric] : null);
    }
    if (!chapterMeta && route.docKey) {
      const matches = chapters.filter((item) => list(item.docs).some((doc) => metaMatchesDoc(doc, route.docKey)));
      if (matches.length > 1 && route.page) {
        for (const candidate of matches) {
          const chapter = await loadMaterialChapter(route.courseId, candidate);
          const found = list(chapter.docs).some((doc, docIndex) => docKeys(doc, candidate.docs?.[docIndex]).has(route.docKey) && findPage(doc, route.page, route.legacyOrdinal));
          if (found) {
            chapterMeta = candidate;
            break;
          }
        }
      }
      chapterMeta = chapterMeta || matches[0];
    }
    chapterMeta = chapterMeta || chapters[0];

    const chapter = await loadMaterialChapter(route.courseId, chapterMeta);
    let docIndex = list(chapter.docs).findIndex((doc, indexInChapter) => {
      return !route.docKey || docKeys(doc, chapterMeta.docs?.[indexInChapter]).has(route.docKey);
    });
    if (docIndex < 0) docIndex = 0;
    const doc = chapter.docs[docIndex] || null;
    const docMeta = chapterMeta.docs?.[docIndex] || {};
    const page = findPage(doc, route.page, route.legacyOrdinal) || list(doc?.pages)[0] || null;
    return { index, chapterMeta, chapter, doc, docMeta, docIndex, page };
  }

  function sourcePdfInfo(context) {
    const { doc, docMeta, page } = context;
    const rawUrl = page?.source_pdf_url || doc?.source_pdf_url || docMeta?.source_pdf_url || "";
    const url = localResourceUrl(rawUrl);
    if (!url || !page) return { url: "", page: null, reason: "未提供公开 PDF" };
    if (page.local_only) return { url, page: null, reason: "本地增补页没有对应的公开 PDF 页" };

    const physical = Number(page.index);
    const mapping = list(page.source_pdf_source_pages?.length ? page.source_pdf_source_pages : doc?.source_pdf_source_pages);
    if (mapping.length) {
      const mappedIndex = mapping.findIndex((item) => Number(item) === physical);
      return mappedIndex >= 0
        ? { url, page: mappedIndex + 1, reason: "" }
        : { url, page: null, reason: "此物理页不在 PDF 页映射中" };
    }

    // 仅兼容没有映射数组的旧连续切片；存在 source_pdf_source_pages 时绝不使用页码减法。
    const range = list(page.source_pdf_pages?.length ? page.source_pdf_pages : doc?.source_pdf_pages).map(Number);
    const pageCount = list(doc?.pages).length;
    if (range.length >= 2 && range.every(Number.isFinite)
      && physical >= range[0] && physical <= range[1]
      && range[1] - range[0] + 1 === pageCount) {
      return { url, page: physical - range[0] + 1, reason: "旧资料按已声明的连续物理页切片定位" };
    }
    return { url, page: null, reason: "缺少可靠的物理页到 PDF 页映射" };
  }

  function pdfHref(info) {
    if (!info.url || !info.page) return "";
    try {
      const url = new URL(info.url);
      url.hash = `page=${info.page}`;
      return url.href;
    } catch (_) {
      return "";
    }
  }

  function sourceRouteFor(context, page = context.page) {
    return {
      view: "source",
      courseId: context.index.course_id,
      chapterId: context.chapterMeta.id,
      docKey: docIdentity(context.doc, context.docMeta),
      page: Number(page.index),
    };
  }

  function fullPdfHref(raw) {
    const safe = localResourceUrl(raw);
    if (!safe) return "";
    try {
      const url = new URL(safe);
      url.hash = "";
      return url.href;
    } catch (_) {
      return "";
    }
  }

  function isCompleteOriginalBook(doc, docMeta) {
    return Boolean(doc?.source_pdf_full_book || docMeta?.source_pdf_full_book)
      || docIdentity(doc, docMeta).startsWith("original_textbook_");
  }

  function renderPdfLibrary(context) {
    const records = context.chapter.docs.map((doc, docIndex) => {
      const meta = context.chapterMeta.docs?.[docIndex] || {};
      return { doc, meta, href: fullPdfHref(doc.source_pdf_url || meta?.source_pdf_url) };
    }).filter((record) => record.href);
    if (!records.length) return { html: "", original: null, count: 0 };
    const currentIdentity = docIdentity(context.doc, context.docMeta);
    records.sort((a, b) => {
      const aOriginal = isCompleteOriginalBook(a.doc, a.meta) ? 0 : 1;
      const bOriginal = isCompleteOriginalBook(b.doc, b.meta) ? 0 : 1;
      if (aOriginal !== bOriginal) return aOriginal - bOriginal;
      return Number(docIdentity(b.doc, b.meta) === currentIdentity)
        - Number(docIdentity(a.doc, a.meta) === currentIdentity);
    });
    const original = records.find((record) => isCompleteOriginalBook(record.doc, record.meta)) || null;
    const cards = records.map(({ doc, meta, href }) => {
      const identity = docIdentity(doc, meta);
      const originalBook = isCompleteOriginalBook(doc, meta);
      const current = identity === currentIdentity;
      const first = doc.pages[0];
      const route = routeHash(sourceRouteFor({ ...context, doc, docMeta: meta }, first));
      return `<article class="source-pdf-card ${originalBook ? "original-textbook" : ""} ${current ? "current" : ""}" data-pdf-doc="${escapeHtml(identity)}">
        <div><span class="source-pdf-kind">${originalBook ? "完整原书 PDF" : "课程资料 PDF"}${current ? " · 当前文档" : ""}</span><h3>${escapeHtml(docTitle(doc, meta))}</h3></div>
        <p>本站本章收录 ${doc.pages.length} 个物理页${originalBook ? "；按钮打开整本原 PDF" : "；按钮打开此文档完整 PDF"}</p>
        <div class="source-pdf-card-actions"><a class="btn-ghost" href="${escapeHtml(route)}">本站阅读原页</a><a class="btn-primary source-pdf-full-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">打开完整 PDF ↗</a></div>
      </article>`;
    }).join("");
    const html = `<details class="source-pdf-library" id="source-pdf-library"><summary><strong>本章 PDF 原件</strong><span>${records.length} 份${original ? " · 含完整原书" : ""} · 点击展开</span></summary><div class="source-pdf-list">${cards}</div></details>`;
    return { html, original, count: records.length };
  }

  function renderTextbookShelf(index, learn, currentChapterId) {
    const books = list(index.textbooks);
    if (!books.length) return { html: "", hasOriginal: false };
    const html = books.map((book) => {
      const chapters = list(book.chapters).slice().sort((a, b) => Number(a.physical_start) - Number(b.physical_start));
      const first = chapters[0];
      if (!first) return "";
      const coverage = book.coverage || {};
      const learningBook = list(learn.textbooks).find((item) => item.source_id === book.source_id) || {};
      const pdf = fullPdfHref(book.source_pdf_url);
      const readRoute = routeHash({ view: "source", courseId: index.course_id, chapterId: first.chapter_id, docKey: first.doc_key, page: first.physical_start });
      const chapterLinks = chapters.map((chapter) => {
        const href = routeHash({ view: "source", courseId: index.course_id, chapterId: chapter.chapter_id, docKey: chapter.doc_key, page: chapter.physical_start });
        const printed = chapter.printed_start != null && chapter.printed_end != null ? `书内 p.${chapter.printed_start}–${chapter.printed_end} · ` : "";
        return `<a class="textbook-chapter-link ${chapter.chapter_id === currentChapterId ? "active" : ""}" data-book-doc="${escapeHtml(chapter.doc_key)}" data-book-page-start="${chapter.physical_start}" data-book-page-end="${chapter.physical_end}" href="${escapeHtml(href)}"><span>${escapeHtml(chapter.title)}</span><small>${printed}PDF p.${chapter.physical_start}–${chapter.physical_end} · ${chapter.page_count} 页</small></a>`;
      }).join("");
      const textStatus = Number(book.ocr_pages || 0) > 0
        ? `原生文字 ${book.native_text_pages || 0} 页 · OCR ${book.ocr_pages} 页（逐条引用仍待目检）`
        : `原生文字 ${book.native_text_pages || 0} 页 · 无文字层页保留页图／PDF`;
      const coreReviewEvidence = learn?.stats?.textbook_review_evidence ?? learningBook.review_evidence_count ?? 0;
      const coreQuestionEvidence = learn?.stats?.textbook_question_evidence ?? learningBook.question_evidence_count ?? 0;
      const corePoints = list(learn.review_points);
      const primaryCounts = {};
      for (const point of corePoints) {
        const kind = primarySourceRef(point)?.kind || "unresolved";
        primaryCounts[kind] = (primaryCounts[kind] || 0) + 1;
      }
      const primaryStatus = Object.entries(primaryCounts)
        .map(([kind, count]) => `${kind === "unresolved" ? "原页待核" : evidenceKindLabel(kind)} ${count}/${corePoints.length}`).join(" · ");
      const evidenceStatus = `复习点主页面：${primaryStatus || "待核"}；教材页只作回读佐证：复习点 ${coreReviewEvidence}/${corePoints.length} · 核心题 ${coreQuestionEvidence}/${list(learn.questions).length}`;
      return `<section class="textbook-shelf" data-textbook-source="${escapeHtml(book.source_id)}">
        <div class="textbook-shelf-heading"><div><span class="eyebrow">课程指定原书 · ${coverage.complete ? "全书页数据已接入" : "页数据覆盖待补"}</span><h2>${escapeHtml(book.title)}</h2><p>${escapeHtml([book.authors, book.edition, book.isbn ? `ISBN ${book.isbn}` : ""].filter(Boolean).join(" · "))}</p></div><div class="textbook-shelf-actions"><a class="btn-ghost" href="${escapeHtml(readRoute)}">从原书第 1 个物理页阅读</a>${pdf ? `<a class="btn-primary original-textbook-pdf-link" href="${escapeHtml(pdf)}" target="_blank" rel="noopener noreferrer">完整原书 PDF ↗</a>` : ""}</div></div>
        <div class="textbook-coverage" aria-label="原书接入覆盖"><span><strong>${coverage.unique_physical_pages || 0}/${book.physical_pages}</strong> 物理页记录</span><span><strong>${coverage.image_pages || 0}/${book.physical_pages}</strong> 页图</span><span><strong>${coverage.searchable_pages || 0}</strong> 页可全文检索</span><span><strong>${chapters.filter((chapter) => chapter.role === "chapter").length}</strong> 正文章目录</span></div>
        <p class="textbook-source-status">${escapeHtml(textStatus)}。${book.no_text_detected_pages ? `另有 ${book.no_text_detected_pages} 个已复核空白页。` : ""}</p>
        <p class="textbook-evidence-boundary">${escapeHtml(evidenceStatus)}。全书可阅读不等于每条复习点已有教材证据；未逐字核验的引用仍只保留真实页级定位。</p>
        <details class="textbook-toc" id="textbook-toc"><summary><strong>全书章节目录与页码</strong><span>${chapters.length} 个连续分段 · 点击展开</span></summary><div class="textbook-toc-grid">${chapterLinks}</div></details>
      </section>`;
    }).join("");
    return { html, hasOriginal: true };
  }

  function pageEvidenceEntries(learn, context) {
    const { chapterMeta, doc, docMeta, page } = context;
    const entries = [];
    const collect = (owner, ownerType) => {
      for (const ref of list(owner?.source_refs).filter(isPageEvidence)) {
        if (Number(ref.page || ref.pdf_page) !== Number(page.index)) continue;
        if (ref.chapter_id && text(ref.chapter_id) !== text(chapterMeta.id)) continue;
        const hints = [ref.doc_key, ref.rel_dir, ref.pdf_name].filter(Boolean);
        if (hints.length && !hints.some((hint) => docMatchStrength(hint, doc, docMeta) > 0)) continue;
        entries.push({ owner, ownerType, ref });
      }
    };
    for (const point of list(learn.review_points)) collect(point, "review_point");
    for (const question of list(learn.questions)) collect(question, "question");
    return entries;
  }

  function evidenceOwnerHref(courseId, entry) {
    if (entry.ownerType === "review_point") return routeHash({ view: "review", courseId, pointId: entry.owner.id });
    return routeHash({ view: "practice", courseId, practiceMode: "types", typeId: entry.owner.type_id, questionId: entry.owner.id });
  }

  function highlightedPageText(rawValue, entries, selectedEvidenceId) {
    const raw = text(rawValue);
    if (!raw) return { html: escapeHtml("当前页没有可用文本，请查看页图。"), quoteCount: 0, selectedHasQuote: false };
    const ranges = [];
    for (const entry of entries) {
      for (const quote of list(entry.ref.quotes).filter(Boolean)) {
        let from = 0;
        while (from < raw.length) {
          const start = raw.indexOf(quote, from);
          if (start < 0) break;
          ranges.push({ start, end: start + quote.length, evidenceId: entry.ref.id, active: entry.ref.id === selectedEvidenceId });
          from = start + quote.length;
        }
      }
    }
    // 同一短语可能同时服务复习点和例题；重叠时合并，不生成嵌套 mark。
    ranges.sort((a, b) => a.start - b.start || b.end - a.end);
    const merged = [];
    for (const range of ranges) {
      const last = merged[merged.length - 1];
      if (last && range.start < last.end) {
        last.end = Math.max(last.end, range.end);
        last.active ||= range.active;
        last.evidenceIds.push(range.evidenceId);
      } else {
        merged.push({ ...range, evidenceIds: [range.evidenceId] });
      }
    }
    let cursor = 0;
    let html = "";
    for (const range of merged) {
      if (range.start < cursor) continue;
      html += escapeHtml(raw.slice(cursor, range.start));
      html += `<mark class="ocr-evidence-mark ${range.active ? "active" : ""}" ${range.active ? 'id="source-active-evidence"' : ""} title="已逐字核验的复习证据">${escapeHtml(raw.slice(range.start, range.end))}</mark>`;
      cursor = range.end;
    }
    html += escapeHtml(raw.slice(cursor));
    return { html, quoteCount: merged.length, selectedHasQuote: merged.some((range) => range.active) };
  }

  async function renderSource(route, learn, version) {
    const context = await resolveSource(route);
    if (version !== state.renderVersion) return null;
    const { index, chapterMeta, chapter, doc, docMeta, page } = context;
    const courseId = route.courseId;
    const header = `<header class="learning-header"><div><span class="eyebrow">01 · 资料</span><h1>${escapeHtml(courseLabel(courseId))}</h1><p>完整原书、课程 PDF 与当前页深链分开列示；页图与原生文字／OCR 文本同屏，检索结果回到真实物理页。</p></div></header>`;
    if (!chapterMeta || !doc || !page) {
      dom.root.innerHTML = `${header}<div class="empty-state">当前课程暂无可阅读的资料页。</div>`;
      return { view: "source", courseId, chapterId: chapterMeta?.id || "", docKey: "", page: null };
    }

    const pages = list(doc.pages);
    const pageIndex = pages.indexOf(page);
    const previous = pages[pageIndex - 1];
    const next = pages[pageIndex + 1];
    const imageUrl = localResourceUrl(page.img_url);
    const pdf = sourcePdfInfo(context);
    const pdfLink = pdfHref(pdf);
    const pdfLibrary = renderPdfLibrary(context);
    const textbookShelf = renderTextbookShelf(index, learn, chapterMeta.id);
    const originalBookLink = !textbookShelf.hasOriginal && pdfLibrary.original
      ? `<a class="btn-primary original-textbook-pdf-link" href="${escapeHtml(pdfLibrary.original.href)}" target="_blank" rel="noopener noreferrer">完整原书 PDF ↗</a>`
      : "";
    const chapterButtons = index.chapters.map((item) => {
      const href = routeHash({ view: "source", courseId, chapterId: item.id, docKey: "", page: null });
      return `<a class="chapter-button ${item.id === chapterMeta.id ? "active" : ""}" href="${escapeHtml(href)}">${escapeHtml(item.title)}<small>${item.doc_count || 0} 个文档 · ${item.page_count || 0} 页</small></a>`;
    }).join("");
    const chapterOptions = index.chapters.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === chapterMeta.id ? "selected" : ""}>${escapeHtml(item.title)}</option>`).join("");
    const docOptions = chapter.docs.map((item, itemIndex) => `<option value="${itemIndex}" ${itemIndex === context.docIndex ? "selected" : ""}>${escapeHtml(docTitle(item, chapterMeta.docs?.[itemIndex]))} · ${list(item.pages).length} 页</option>`).join("");
    const focusPoints = list(chapterMeta.focus_points).slice(0, 3);
    const evidenceEntries = pageEvidenceEntries(learn, context);
    const highlighted = highlightedPageText(page.text || page.preview || "", evidenceEntries, route.evidenceId || "");
    const selectedEntry = evidenceEntries.find((entry) => entry.ref.id === route.evidenceId);
    const evidenceNavigation = evidenceEntries.length ? `<div class="page-evidence-strip"><strong>本页 ${evidenceEntries.length} 条学习证据 · ${highlighted.quoteCount} 处页文本高亮</strong><div>${evidenceEntries.slice(0, 8).map((entry) => `<a class="${entry.ref.id === route.evidenceId ? "active" : ""}" href="${escapeHtml(evidenceOwnerHref(courseId, entry))}">${escapeHtml(entry.ownerType === "review_point" ? "复习点" : "例题")} · ${escapeHtml(plainSnippet(entry.owner.title || entry.owner.stem, 34))}</a>`).join("")}</div><small>高亮仅来自当前页原生文字或 OCR 的逐字命中；页图保持原貌，公式、表格与关键数值仍应打开 PDF 复核。</small></div>` : "";
    const selectedBoundary = selectedEntry && !highlighted.selectedHasQuote ? `<p class="evidence-page-only">已按真实页码定位这条证据；它没有可逐字核验的页文本高亮，因此不伪造标记。</p>` : "";

    dom.root.innerHTML = `${header}
      <div class="workspace-grid">
        <aside class="chapter-sidebar" aria-label="资料章节">
          <p class="sidebar-label">章节</p>
          <div class="chapter-list desktop-chapter-list">${chapterButtons}</div>
          <select class="mobile-select" id="source-chapter-select" aria-label="切换资料章节">${chapterOptions}</select>
        </aside>
        <section class="learning-stage">
          ${textbookShelf.html || `<div class="stage-heading-row"><div class="stage-heading"><span class="eyebrow">当前章节</span><h2>${escapeHtml(chapter.title || chapterMeta.title)}</h2><p>本章 ${pdfLibrary.count} 份 PDF 原件，只载入当前章 JSON。</p></div><div class="source-heading-actions">${originalBookLink}</div></div>`}
          <div class="document-picker">
            <label>当前文档<select id="source-doc-select">${docOptions}</select></label>
            <div class="document-pdf-action"><span class="document-meta">${escapeHtml(docMeta.page_count || pages.length)} 页 · 当前物理页 p.${escapeHtml(page.index)}</span>${pdfLink ? `<a class="btn-primary source-pdf-deep-link" href="${escapeHtml(pdfLink)}" target="_blank" rel="noopener noreferrer">当前页定位 PDF · 第 ${pdf.page} 页 ↗</a>` : `<button class="btn-secondary source-pdf-deep-link" disabled title="${escapeHtml(pdf.reason)}">当前页 PDF 不可定位</button>`}</div>
          </div>
          ${pdfLibrary.html}
          <article class="reader-card">
            <div class="reader-toolbar">
              <span class="page-position">当前文档第 ${pageIndex + 1} / ${pages.length} 页 · 物理页 p.${escapeHtml(page.index)}</span>
              ${previous ? `<a class="btn-ghost" href="${escapeHtml(routeHash(sourceRouteFor(context, previous)))}">← 上一页</a>` : `<button class="btn-ghost" disabled>← 上一页</button>`}
              ${next ? `<a class="btn-ghost" href="${escapeHtml(routeHash(sourceRouteFor(context, next)))}">下一页 →</a>` : `<button class="btn-ghost" disabled>下一页 →</button>`}
            </div>
            <div class="reader-columns">
              <div class="page-image-pane">
                ${imageUrl ? `<button type="button" class="page-image-button" id="source-image-button" aria-label="放大当前资料页"><img id="source-page-image" src="${escapeHtml(imageUrl)}" alt="${escapeHtml(`${docTitle(doc, docMeta)}，物理页 ${page.index}`)}" loading="eager" fetchpriority="high" decoding="async"></button>` : `<div class="page-unavailable">当前页没有可显示的页图，请阅读右侧文本。</div>`}
              </div>
              <div class="page-text-pane"><h3>当前页文本 · 证据高亮</h3>${evidenceNavigation}${selectedBoundary}<pre class="page-text">${highlighted.html}</pre><p class="page-source-note">页码采用资料中的物理页 index；PDF 页由物理页映射数组定位。</p>${pdf.reason ? `<p class="page-source-note">${escapeHtml(pdf.reason)}</p>` : ""}</div>
            </div>
          </article>
          ${focusPoints.length ? `<section class="context-section"><h3>本章复习点</h3><p>从原页回到一次一个点的理解。</p><div class="context-actions">${focusPoints.map((point) => `<a class="knowledge-link" href="${escapeHtml(routeHash({ view: "review", courseId, pointId: point.id }))}">${escapeHtml(point.title)}</a>`).join("")}</div></section>` : ""}
        </section>
      </div>`;

    $("source-chapter-select")?.addEventListener("change", (event) => go({ view: "source", courseId, chapterId: event.target.value, docKey: "", page: null }));
    $("source-doc-select")?.addEventListener("change", (event) => {
      const selectedDoc = chapter.docs[Number(event.target.value)];
      const firstPage = list(selectedDoc?.pages)[0];
      if (!selectedDoc || !firstPage) return;
      go(sourceRouteFor({ ...context, doc: selectedDoc, docMeta: chapterMeta.docs?.[Number(event.target.value)] || {}, page: firstPage }, firstPage));
    });
    if (imageUrl) {
      $("source-image-button")?.addEventListener("click", () => openPageDialog(imageUrl, `物理页 ${page.index}`));
      $("source-page-image")?.addEventListener("error", (event) => {
        const pane = event.target.closest(".page-image-pane");
        if (pane) pane.innerHTML = '<div class="page-unavailable">页图加载失败；当前页文本仍可阅读，也可尝试打开 PDF。</div>';
      }, { once: true });
    }
    if (selectedEntry) {
      $("source-active-evidence")?.scrollIntoView({ block: "center", behavior: "auto" });
    }
    return { ...sourceRouteFor(context), pointId: selectedEntry?.ownerType === "review_point" ? selectedEntry.owner.id : "", evidenceId: selectedEntry?.ref.id || "" };
  }

  function openPageDialog(url, alt) {
    const safe = localResourceUrl(url);
    if (!safe || !dom.pageDialog) return;
    dom.pageDialogImage.src = safe;
    dom.pageDialogImage.alt = text(alt, "放大的资料原页");
    if (!dom.pageDialog.open) dom.pageDialog.showModal();
  }

  // ------------------------------ 复习点 ------------------------------

  function pointChapters(learn) {
    const points = list(learn.review_points);
    const ids = [];
    const seen = new Set();
    for (const chapter of list(learn.chapters)) {
      if (points.some((point) => text(point.chapter_id) === text(chapter.id)) && !seen.has(chapter.id)) {
        ids.push({ id: text(chapter.id), title: text(chapter.title, "综合") });
        seen.add(chapter.id);
      }
    }
    for (const point of points) {
      const id = text(point.chapter_id || "other");
      if (!seen.has(id)) {
        ids.push({ id, title: text(point.chapter, "综合") });
        seen.add(id);
      }
    }
    return ids;
  }

  function typeProfile(learn, typeId) {
    const topLevel = learn.type_profiles?.[typeId];
    if (topLevel) return topLevel;
    return list(learn.question_types).find((profile) => profile.id === typeId) || null;
  }

  function mergedEvidence(evidence) {
    const nested = evidence?.source_evidence || {};
    const merged = { ...nested, ...(evidence || {}) };
    for (const key of ["pdf_page", "pages", "rel_dir", "pdf_name", "doc_key", "chapter", "chapter_id", "chapter_num"]) {
      const missing = merged[key] === null || merged[key] === undefined || merged[key] === ""
        || (Array.isArray(merged[key]) && !merged[key].length);
      if (missing && nested[key] !== undefined) merged[key] = nested[key];
    }
    return merged;
  }

  function legacyEvidencePage(evidence) {
    const merged = mergedEvidence(evidence);
    const value = Number(merged.page || merged.pdf_page || list(merged.pages)[0]);
    return Number.isInteger(value) && value > 0 ? value : null;
  }

  function isPageEvidence(ref) {
    return ["textbook", "teacher_slide"].includes(text(ref?.kind)) && legacyEvidencePage(ref);
  }

  function localSourceRefs(item) {
    const explicit = list(item?.source_refs).filter(isPageEvidence);
    if (explicit.length) return explicit;
    const page = legacyEvidencePage(item);
    const merged = mergedEvidence(item);
    if (!page || !(merged.doc_key || merged.rel_dir || merged.pdf_name)) return [];
    const identity = `${text(merged.doc_key || merged.rel_dir || merged.pdf_name)} ${text(item?.chapter_id)}`;
    const kind = text(item?.course).includes("maogai") || identity.includes("环境影响评价（第三版）") ? "textbook" : "teacher_slide";
    return [{ ...merged, id: `${text(item?.id || "source")}:legacy:${page}`, owner_id: item?.id || "", owner_type: item?.stem ? "question" : "review_point", kind, page, quotes: [], verification: "legacy_exact_source" }];
  }

  function allSourceRefs(item) {
    const refs = list(item?.source_refs);
    const pages = localSourceRefs(item);
    const missingPages = pages.filter((page) => !refs.some((ref) => ref.id === page.id));
    return [...missingPages, ...refs];
  }

  function primarySourceRef(item) {
    const pages = localSourceRefs(item).filter((ref) => ref.verified !== false);
    const preferred = text(item?.primary_source_ref_id);
    return pages.find((ref) => text(ref.id) === preferred) || pages[0] || null;
  }

  function evidencePage(evidence) {
    const primary = isPageEvidence(evidence) ? evidence : primarySourceRef(evidence);
    return primary ? legacyEvidencePage(primary) : legacyEvidencePage(evidence);
  }

  function textbookProvenanceLabel(ref) {
    const source = text(ref?.text_source);
    const verification = text(ref?.verification || ref?.source_status);
    const original = source.startsWith("original_pdf") || verification.startsWith("original_pdf");
    const ocr = source.includes("ocr") || verification.includes("ocr");
    if (original) return ocr ? "完整原PDF页图 OCR · 待目检" : "完整原PDF内嵌文字";
    if (ocr || verification.includes("preview")) return "官方预览页图 OCR · 待目检";
    return "教材页文本 · 待原页复核";
  }

  function textbookEvidenceBlock(evidence, questionBound = false) {
    if (!evidence?.excerpt || !evidencePage(evidence)) return "";
    const sourceLabel = textbookProvenanceLabel(evidence);
    const original = sourceLabel.startsWith("完整原PDF");
    const printed = Number(evidence.printed_page);
    const pageLabel = `${Number.isInteger(printed) && printed > 0 ? `书内 p.${printed} · ` : ""}PDF 物理页 p.${evidencePage(evidence)}`;
    const methodLabel = evidence.match_method === "curated_multiple_exact_anchors" ? "人工摘要 · 多锚点逐页复核" : "多个独立短语精确匹配";
    return `<aside class="textbook-evidence"><div class="evidence-heading"><strong>教材佐证</strong><span>${escapeHtml(sourceLabel)}</span></div><blockquote>${escapeHtml(evidence.excerpt)}</blockquote><p>${escapeHtml(evidence.source_title || "课程教材")} · ${escapeHtml(evidence.edition || "版本已核")}</p><p>${escapeHtml(pageLabel)} · ${escapeHtml(methodLabel)}</p><small>${questionBound ? "用于核对解析，不把教材未附答案题伪造成权威答案。" : `只支持当前知识点的对应内容，不代表整段课堂改写均已逐字核验。${original ? "完整原PDF与页图可在资料页按物理页打开。" : "公开版不附旧预览来源的完整书籍。"}`}</small></aside>`;
  }

  function sourceProvenanceLabel(ref) {
    if (ref?.kind === "textbook") return textbookProvenanceLabel(ref);
    const source = text(ref?.text_source || ref?.page_text_source);
    const verification = text(ref?.verification || ref?.page_verification);
    if (source.includes("ocr") || verification.includes("ocr")) return "教师资料页图 OCR · 待目检";
    return "教师资料原页 · 页图为准";
  }

  function evidenceKindLabel(kind) {
    return ({ textbook: "教材原页", teacher_slide: "教师课件", teacher_audio: "教师讲解片段", teacher_transcript: "教师串讲转写" })[kind] || "来源证据";
  }

  function evidencePageLabel(ref) {
    const printed = Number(ref?.printed_page);
    return `${Number.isInteger(printed) && printed > 0 ? `书内 p.${printed} · ` : ""}物理页 p.${legacyEvidencePage(ref)}`;
  }

  function evidencePdfHref(ref, learn) {
    const targetRef = list(ref?.source_pdf);
    const url = localResourceUrl(ref?.source_pdf_url || list(learn?.source_pdf_files)[Number(targetRef[0])]);
    const page = Number(ref?.source_pdf_page || targetRef[1]);
    if (!url || !Number.isInteger(page) || page < 1) return "";
    const target = new URL(url);
    target.hash = `page=${page}`;
    return target.href;
  }

  function renderEvidencePanel(item, learn = null) {
    const refs = allSourceRefs(item);
    const pages = refs.filter(isPageEvidence);
    const spoken = refs.filter((ref) => ["teacher_audio", "teacher_transcript"].includes(ref.kind));
    const external = list(item?.external_resources).concat(list(item?.external_resource_ids).map((id) => learn?.public_resources?.[id]).filter(Boolean));
    if (!pages.length && !spoken.length && !external.length) return "";
    const pageHtml = pages.map((ref) => {
      const quotes = list(ref.quotes).filter(Boolean);
      const provenance = sourceProvenanceLabel(ref);
      const quoteLabel = ref.quote_status === "exact_ocr_quote" && quotes.length ? "逐字高亮已核" : "页级定位 · 无逐字高亮";
      const pdfLink = evidencePdfHref(ref, learn);
      const pdfPage = Number(ref.source_pdf_page || list(ref.source_pdf)[1]);
      return `<article class="source-evidence-card ${ref.kind === "textbook" ? "textbook-source" : "teacher-source"}">
        <div class="evidence-heading"><strong>${escapeHtml(evidenceKindLabel(ref.kind))}</strong><span>${escapeHtml(quoteLabel)}</span></div>
        <p>${escapeHtml(ref.title || ref.pdf_name || ref.rel_dir || ref.doc_key || "课程资料")} · ${escapeHtml(evidencePageLabel(ref))}</p>
        ${provenance ? `<p class="evidence-provenance">${escapeHtml(provenance)}</p>` : ""}
        ${quotes.length ? `<blockquote>${escapeHtml(quotes[0])}</blockquote>` : `<small>${escapeHtml(ref.note || "来源页码已经核验；未把不相符的文字硬标成原句。")}</small>`}
        ${ref.kind === "textbook" && ["answer_evidence", "concept_support"].includes(ref.role) ? `<small>仅支持相关解析概念，不证明整道情境题出自教材，也不生成权威答案。</small>` : ""}
        <div class="evidence-card-actions">
          <button type="button" class="btn-secondary evidence-route-button" data-evidence-route="${escapeHtml(ref.id)}">打开原页并定位重点</button>
          ${pdfLink ? `<a class="btn-ghost evidence-pdf-link" href="${escapeHtml(pdfLink)}" target="_blank" rel="noopener noreferrer">直接打开 PDF · 第 ${pdfPage} 页</a>` : ""}
        </div>
      </article>`;
    }).join("");
    const spokenHtml = spoken.map((ref) => {
      const isAudio = ref.kind === "teacher_audio";
      const audioUrl = isAudio ? localResourceUrl(ref.audio_url) : "";
      const range = isAudio ? `${Number(ref.start).toFixed(2)}–${Number(ref.end).toFixed(2)} 秒` : `${escapeHtml(ref.transcript || ref.recording_id || "课堂转写")}${ref.line_start ? ` · L${escapeHtml(ref.line_start)}${ref.line_end ? `–${escapeHtml(ref.line_end)}` : ""}` : ""}`;
      const excerpt = text(ref.excerpt).trim();
      return `<article class="source-evidence-card speech-source">
        <div class="evidence-heading"><strong>${escapeHtml(evidenceKindLabel(ref.kind))}</strong><span>${escapeHtml(range)}</span></div>
        ${audioUrl ? `<audio id="segment-audio-${escapeHtml(ref.id)}" controls preload="none" src="${escapeHtml(audioUrl)}">当前浏览器不支持音频播放。</audio><button type="button" class="btn-primary segment-play-button" data-segment-play="${escapeHtml(ref.id)}">▶ 只播放老师强调的这一段</button>` : `<p class="audio-local-note">${isAudio ? "原音仅本地副本提供；公开网页保留校订讲解，不放失效播放器。" : "当前只有课堂转写定位，没有可安全播放的原音，不伪造音频链接。"}</p>`}
        ${excerpt ? `<details class="speech-transcript"><summary>查看这一段老师讲了什么</summary><p>${escapeHtml(excerpt)}</p></details>` : ""}
      </article>`;
    }).join("");
    const externalHtml = external.map((resource) => {
      const href = safeLinkUrl(resource.url);
      if (!href) return "";
      return `<a class="external-evidence-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"><strong>${escapeHtml(resource.title || "公开课程资源")}</strong><span>${escapeHtml(resource.institution || "校外公开资源")}</span><small>${escapeHtml(resource.description || resource.note || "仅作延伸，不替代任课教师重点。")}</small></a>`;
    }).join("");
    return `<section class="evidence-panel" aria-label="出处与回源"><div class="evidence-panel-heading"><h4>出处与回源</h4><p>教材、教师课件与课堂讲解分别标注；校外资源只作延伸。</p></div>${pages.length ? `<div class="evidence-source-grid">${pageHtml}</div>` : ""}${spoken.length ? `<div class="evidence-source-grid">${spokenHtml}</div>` : ""}${externalHtml ? `<div class="external-evidence-list"><h5>公开课程延伸 · 非任课教师原话</h5>${externalHtml}</div>` : ""}</section>`;
  }

  function renderPrimaryPage(item) {
    const ref = primarySourceRef(item);
    if (!ref) return `<div class="note-box">当前复习点没有可靠的原页映射；不猜页。可先独立回忆，再进入关联试题。</div>`;
    const image = localResourceUrl(ref.page_image_url || item.page_image);
    const title = ref.source_title || ref.title || ref.pdf_name || ref.rel_dir || ref.doc_key || "课程原始资料";
    return `<figure class="review-primary-page">
      <figcaption><span><strong>${escapeHtml(evidenceKindLabel(ref.kind))}</strong> · ${escapeHtml(title)}</span><span>${escapeHtml(evidencePageLabel(ref))} · ${escapeHtml(sourceProvenanceLabel(ref))}</span></figcaption>
      ${image ? `<a href="${escapeHtml(image)}" target="_blank" rel="noopener noreferrer" title="打开原页大图"><img id="review-page-image" src="${escapeHtml(image)}" alt="${escapeHtml(title)}，${escapeHtml(evidencePageLabel(ref))}" loading="eager" decoding="async"></a>` : `<div class="note-box">原页身份和物理页已保留，但当前证据没有可靠页图地址；请使用下方按钮进入资料页核对。</div>`}
      <p>${escapeHtml(item.page_evidence_boundary || "核心页是本题的学习与纠错入口，不代表教师另行划定的考试范围。文字导读不能替代原页。")}</p>
    </figure>`;
  }

  async function openEvidenceSource(courseId, ref, button) {
    if (button) button.disabled = true;
    try {
      const route = await resolveEvidenceRoute(courseId, ref);
      if (!route) throw new Error("没有找到与这条证据精确匹配的资料物理页");
      go(route);
    } catch (error) {
      toast(error.message || "无法定位资料页");
      if (button) button.disabled = false;
    }
  }

  function playEvidenceSegment(ref, button) {
    const audio = $(`segment-audio-${ref.id}`);
    if (!audio || !localResourceUrl(ref.audio_url)) {
      toast("这段原音只在本地副本提供，当前公开版没有音频文件");
      return;
    }
    const start = Number(ref.start);
    const end = Number(ref.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      toast("音频时间段无效，已停止播放");
      return;
    }
    document.querySelectorAll("audio").forEach((other) => { if (other !== audio) other.pause(); });
    const original = button.textContent;
    button.disabled = true;
    let segmentStarted = false;
    const stop = () => {
      audio.pause();
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("ended", stop);
      audio.removeEventListener("error", onError);
      audio.removeEventListener("seeked", startPlayback);
      button.disabled = false;
      button.textContent = original;
    };
    const onError = () => { stop(); toast("原音加载失败；仍可以阅读校订讲解和原页证据"); };
    const onTime = () => {
      // seek 尚未完成时 currentTime 可以短暂为 0；此时不能误停，也尚未开始播放。
      if (!segmentStarted && audio.currentTime < start - 1) return;
      segmentStarted = true;
      if (audio.currentTime >= end || audio.currentTime < start - 1) stop();
      else button.textContent = `播放中 · ${Math.max(0, end - audio.currentTime).toFixed(1)} 秒后结束`;
    };
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("ended", stop);
    audio.addEventListener("error", onError);
    const startPlayback = () => {
      // 定位未完成前绝不 play，避免服务器忽略 seek 时从录音开头泄露无关讲解。
      if (audio.currentTime < start - 0.1 || audio.currentTime >= end) {
        stop();
        toast("原音尚未定位到教师讲解起点，已拒绝从其他位置播放");
        return;
      }
      audio.play().catch(() => { stop(); toast("浏览器未能播放原音，请使用音频控件或阅读校订讲解"); });
    };
    const begin = () => {
      if (audio.duration && end > audio.duration + 0.05) { stop(); toast("证据时间段超出原音长度，已拒绝播放"); return; }
      if (Math.abs(audio.currentTime - start) > 0.05) {
        audio.addEventListener("seeked", startPlayback, { once: true });
        audio.currentTime = start;
      } else startPlayback();
    };
    if (audio.readyState >= 1) begin();
    else {
      audio.addEventListener("loadedmetadata", begin, { once: true });
      // preload=none 时仅等待 loadedmetadata 不会主动联网；必须由这次明确点击触发加载。
      audio.load();
    }
  }

  function bindEvidencePanel(courseId, item) {
    const refs = allSourceRefs(item);
    document.querySelectorAll("[data-evidence-route]").forEach((button) => {
      const ref = refs.find((candidate) => candidate.id === button.dataset.evidenceRoute);
      if (ref) button.addEventListener("click", () => openEvidenceSource(courseId, ref, button));
    });
    document.querySelectorAll("[data-segment-play]").forEach((button) => {
      const ref = refs.find((candidate) => candidate.id === button.dataset.segmentPlay);
      if (ref) button.addEventListener("click", () => playEvidenceSegment(ref, button));
    });
  }

  async function renderReviewSource(point) {
    const ref = primarySourceRef(point);
    if (ref) await openEvidenceSource(state.route.courseId, ref, $("review-source-button"));
  }

  function practiceRouteForQuestion(courseId, question) {
    const target = question?.practice_target || {};
    return {
      view: "practice", courseId, practiceMode: "self",
      selfMode: target.mode || question?.origin_mode || "",
      chapterId: target.chapter_id || question?.chapter_id || "",
      questionId: target.question_id || question?.id || "",
    };
  }

  function reviewSubnav(courseId, active) {
    const queueLink = (mode, label) => `<a class="${active === mode ? "btn-primary" : "btn-secondary"}" href="#review/${encodeURIComponent(courseId)}/queue/${mode}">${label}</a>`;
    return `<nav class="context-actions practice-core-subnav" aria-label="复习方式"><a class="btn-secondary" href="#dashboard">行动首页</a>${queueLink("smart", "智能一轮")}${queueLink("weak", "只打红黄")}${active === "repair" ? queueLink("repair", "失败补漏") : ""}<a class="${active === "map" ? "btn-primary" : "btn-secondary"}" href="#review/${encodeURIComponent(courseId)}">复习地图</a></nav>`;
  }

  function renderReview(route, learn) {
    const allPoints = list(learn.review_points).filter((point) => point?.id);
    const courseId = route.courseId;
    state.courseData.set(courseId, { points: allPoints, learn });
    const points = window.StudyLoopUI.filterReviewPoints(courseId, allPoints, route.reviewQueue || "");
    const queueTitle = route.reviewQueue === "repair" ? "失败补漏 · 修完后回原错题再测" : route.reviewQueue === "weak" ? "只打红黄 · 最近独立回忆优先" : route.reviewQueue === "smart" ? "智能一轮 · 到期红黄 → 新点 → 到期绿灯" : "复习地图 · 阅读不计为已提取";
    const header = `<header class="learning-header"><div><span class="eyebrow">01 · 复习 / ${escapeHtml(queueTitle)}</span><h1>${escapeHtml(courseLabel(courseId))}</h1><p>${escapeHtml(learn.headline || "先遮住讲解独立回忆，再按真实结果补漏和调度。")}</p></div></header>${reviewSubnav(courseId, route.reviewQueue || "map")}`;
    if (!points.length) {
      dom.root.innerHTML = `${header}<div class="empty-state">${route.reviewQueue === "repair" ? "当前没有带已核验复习点映射的未稳错题。没有映射时不猜测；可直接回原错题再测。" : route.reviewQueue ? "当前队列没有待复习点；这不等于全科掌握。可回行动首页，由最新证据重新排队。" : "当前课程没有已构建的复习点。可到资料原页阅读，或进入一次一题自测。"}</div><div class="context-actions"><a class="btn-secondary" href="#dashboard">回行动首页</a><a class="btn-primary" href="${escapeHtml(routeHash(defaultRoute("practice", courseId)))}">去实战</a></div>`;
      return { view: "review", courseId, pointId: "", reviewQueue: route.reviewQueue || "" };
    }

    const point = points.find((item) => item.id === route.pointId) || points[0];
    const chapters = pointChapters(learn);
    const chapterId = text(point.chapter_id || "other");
    const chapter = chapters.find((item) => item.id === chapterId) || { id: chapterId, title: text(point.chapter, "综合") };
    const chapterPoints = points.filter((item) => text(item.chapter_id || "other") === chapterId);
    const globalIndex = points.indexOf(point);
    const localIndex = chapterPoints.indexOf(point);
    const previous = points[globalIndex - 1];
    const next = points[globalIndex + 1];
    const profile = typeProfile(learn, point.type_id);
    const questions = list(learn.questions);
    const questionMap = new Map(questions.map((question) => [text(question.id), question]));
    const related = [...new Set(list(point.question_ids).map(String))].map((id) => questionMap.get(id)).filter(Boolean);
    const seenKey = `${courseId}/${point.id}`;
    state.progress.reviewSeen[seenKey] = Date.now();
    saveProgress();

    const chapterLinks = chapters.map((item) => {
      const first = points.find((candidate) => text(candidate.chapter_id || "other") === item.id);
      if (!first) return "";
      return `<a class="chapter-button ${item.id === chapterId ? "active" : ""}" href="${escapeHtml(window.StudyLoopUI.reviewPointRoute(courseId, first.id))}">${escapeHtml(item.title)}<small>${points.filter((candidate) => text(candidate.chapter_id || "other") === item.id).length} 个复习点</small></a>`;
    }).join("");
    const chapterOptions = chapters.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === chapterId ? "selected" : ""}>${escapeHtml(item.title)}</option>`).join("");
    const pointLinks = chapterPoints.map((item, index) => `<a class="point-button ${item.id === point.id ? "active" : ""}" href="${escapeHtml(window.StudyLoopUI.reviewPointRoute(courseId, item.id))}">${escapeHtml(item.title)}<small>本章 ${index + 1} / ${chapterPoints.length}</small></a>`).join("");
    const steps = list(profile?.steps);
    const primarySource = primarySourceRef(point);
    const sourceAvailable = Boolean(primarySource);
    const pagePrimary = point.focus_kind === "source_page" || point.core_question_id;
    const scopeLabel = route.reviewQueue ? `当前队列 ${globalIndex + 1} / ${points.length}` : `全课程 ${globalIndex + 1} / ${points.length}`;
    const previousControl = (extraClass = "") => previous
      ? `<a class="btn-ghost ${extraClass}" data-review-step="previous" href="${escapeHtml(window.StudyLoopUI.reviewPointRoute(courseId, previous.id))}">← 上一个复习点</a>`
      : `<button type="button" class="btn-ghost ${extraClass}" data-review-step="previous" disabled>← 上一个复习点</button>`;
    const nextControl = (extraClass = "") => next
      ? `<a class="btn-primary ${extraClass}" data-review-step="next" href="${escapeHtml(window.StudyLoopUI.reviewPointRoute(courseId, next.id))}">下一个复习点 →</a>`
      : `<button type="button" class="btn-primary ${extraClass}" data-review-step="next" disabled>下一个复习点 →</button>`;
    const coreSection = pagePrimary
      ? `<section class="lesson-section teach-content review-page-section"><h3><span class="section-index">01</span>本题核心原页${primarySource ? ` · ${escapeHtml(evidenceKindLabel(primarySource.kind))}` : ""}</h3>${renderPrimaryPage(point)}<details class="review-reading-guide" open><summary>这页看什么 · 教师参考与答案边界</summary><div class="prose" id="review-core"></div></details><details class="review-all-evidence"><summary>其他关联原页、摘录与来源信息</summary>${renderEvidencePanel(point, learn)}${textbookEvidenceBlock(point.textbook_evidence)}</details></section>`
      : `<section class="lesson-section teach-content"><h3><span class="section-index">01</span>核心讲解</h3><div class="prose" id="review-core"></div>${renderEvidencePanel(point, learn)}${textbookEvidenceBlock(point.textbook_evidence)}</section>`;

    dom.root.innerHTML = `${header}
      <div class="lesson-layout">
        <aside class="chapter-sidebar" aria-label="复习点章节与本章导航">
          <p class="sidebar-label">章节</p>
          <div class="chapter-list desktop-chapter-list">${chapterLinks}</div>
          <select class="mobile-select" id="review-chapter-select" aria-label="切换复习点章节">${chapterOptions}</select>
          <p class="sidebar-label" style="margin-top:18px">本章复习点</p>
          <div class="point-list desktop-point-list">${pointLinks}</div>
          <select class="mobile-select" id="review-point-select" aria-label="切换本章复习点">${chapterPoints.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === point.id ? "selected" : ""}>${escapeHtml(item.title)}</option>`).join("")}</select>
        </aside>
        <main class="learning-stage">
          <article class="lesson-article teach-hidden" id="review-article">
            <div class="review-position-bar" aria-label="复习点位置与前后导航">
              <div><strong>${escapeHtml(scopeLabel)}</strong><span>本章 ${localIndex + 1} / ${chapterPoints.length}</span><kbd>←</kbd><kbd>→</kbd><small>电脑键盘可切换</small></div>
              <div class="review-position-actions">${previousControl()}${nextControl()}</div>
            </div>
            <span class="eyebrow">${escapeHtml(chapter.title)}${pagePrimary ? " · 核心题对应原页" : ""}</span>
            <h2>${escapeHtml(point.title)}</h2>
            <div class="lesson-meta">${point.tag ? `<span class="meta-chip">${escapeHtml(point.tag)}</span>` : ""}${profile?.title ? `<span class="meta-chip">${escapeHtml(profile.title)}</span>` : ""}</div>
            <div class="self-explain-bar"><span>${pagePrimary ? "先遮住原页与讲解，独立回忆；核对时再恢复。" : "先遮住讲解，尝试口头复述；再打开核对。"}<small class="review-key-hints"><kbd>空格</kbd>显示／遮挡 · <kbd>O</kbd>回原页 · <kbd>1–4</kbd>揭示后评分 · <kbd>←</kbd><kbd>→</kbd>切换复习点</small></span><button type="button" class="btn-secondary" id="recall-toggle" title="快捷键：空格" aria-keyshortcuts="Space" aria-pressed="true">${pagePrimary ? "显示原页与讲解，核对自忆" : "显示讲解，核对自忆"}</button></div>
            ${coreSection}
            ${pagePrimary ? "" : `<section class="lesson-section teach-content"><h3><span class="section-index">02</span>怎么理解</h3>${profile ? `<p class="muted">${escapeHtml(profile.description || profile.short || "")}</p>${steps.length ? `<ol class="method-list">${steps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol>` : `<div class="note-box">当前题型配置没有提供理解步骤，不另行编造。</div>`}` : `<div class="note-box">当前复习点没有可靠的 type_profiles 配置，不另行编造理解步骤。</div>`}</section>`}
            ${point.pitfalls_md ? `<section class="lesson-section teach-content"><h3><span class="section-index">${pagePrimary ? "02" : "03"}</span>明确存在的易错边界</h3><div class="pitfall-box prose" id="review-pitfalls"></div></section>` : ""}
            <section class="lesson-section"><h3><span class="section-index">${pagePrimary ? "03" : "04"}</span>对应核心试题</h3>${related.length ? `<p class="mapping-note">答错或不确定时回到本点与原页；进入试题后仍先独立作答。</p><div class="context-actions">${related.map((question) => `<a class="knowledge-link" href="${escapeHtml(routeHash(practiceRouteForQuestion(courseId, question)))}">先作答 · ${escapeHtml(question.source_label || KIND_LABELS[question.kind] || "核心题")} · ${escapeHtml(plainSnippet(question.stem, 48))}</a>`).join("")}</div>` : `<p class="mapping-note">当前复习点没有可靠关联试题，不强行配对。</p>`}</section>
            <div id="review-rating">${window.StudyLoopUI.reviewControls(point, true)}</div>
            <div class="lesson-actions">
              ${previousControl()}${nextControl()}
              ${sourceAvailable ? `<button type="button" class="btn-secondary" id="review-source-button" title="快捷键：O" aria-keyshortcuts="O">回${escapeHtml(evidenceKindLabel(primarySource.kind))} · ${escapeHtml(evidencePageLabel(primarySource))}<kbd class="button-key">O</kbd></button>` : ""}
            </div>
          </article>
        </main>
      </div>`;

    setMarkdown($("review-core"), point.content_md);
    if (point.pitfalls_md) setMarkdown($("review-pitfalls"), point.pitfalls_md);
    bindEvidencePanel(courseId, point);
    $("review-chapter-select")?.addEventListener("change", (event) => {
      const first = points.find((candidate) => text(candidate.chapter_id || "other") === event.target.value);
      if (first) go(window.StudyLoopUI.reviewPointRoute(courseId, first.id));
    });
    $("review-point-select")?.addEventListener("change", (event) => go(window.StudyLoopUI.reviewPointRoute(courseId, event.target.value)));
    $("recall-toggle")?.addEventListener("click", (event) => {
      const article = $("review-article");
      const hidden = article.classList.toggle("teach-hidden");
      event.currentTarget.textContent = hidden
        ? (pagePrimary ? "显示原页与讲解，核对自忆" : "显示讲解，核对自忆")
        : (pagePrimary ? "遮挡原页与讲解，先自忆" : "遮挡讲解，先自忆");
      event.currentTarget.setAttribute("aria-pressed", String(hidden));
      const rating = $("review-rating");
      if (rating) rating.innerHTML = window.StudyLoopUI.reviewControls(point, hidden);
      state.loopStore.appendEvent({
        id: `review-${hidden ? "recall" : "reveal"}:${courseId}:${point.id}:${Date.now()}`,
        at: new Date().toISOString(), type: hidden ? "recall_started" : "answer_revealed",
        courseId, itemId: point.id, itemType: "review_point",
        detail: `${point.tier || point.source_kind || "unknown"}/${point.answer_status || "unknown"}`,
      });
      if (hidden) {
        document.querySelectorAll("audio").forEach((audio) => audio.pause());
        state.progress.recalled[seenKey] = Date.now();
        saveProgress();
      }
    });
    if (sourceAvailable) $("review-source-button")?.addEventListener("click", () => renderReviewSource(point));
    return { view: "review", courseId, pointId: point.id, reviewQueue: route.reviewQueue || "" };
  }

  // ------------------------------ 题型精讲 ------------------------------

  function practiceSubnav(courseId, active) {
    return `<div class="context-actions practice-core-subnav"><a class="${active === "self" ? "btn-primary" : "btn-secondary"}" href="${escapeHtml(routeHash({ view: "practice", courseId, practiceMode: "self", selfMode: "", chapterId: "", questionId: "" }))}">核心试题 · 先作答</a><a class="${active === "wrongbook" ? "btn-primary" : "btn-secondary"}" href="${escapeHtml(routeHash({ view: "practice", courseId, practiceMode: "wrongbook" }))}">错题回练</a></div>`;
  }

  function renderPracticeWrongbook(route) {
    const courseId = route.courseId;
    const header = `<header class="learning-header"><div><span class="eyebrow">03 · 试题 / 错题回练</span><h1>${escapeHtml(courseLabel(courseId))}</h1><p>错题只是试题的筛选结果：不看答案再测，仍从原题回源纠错。</p></div></header>`;
    dom.root.innerHTML = `${header}${practiceSubnav(courseId, "wrongbook")}${window.StudyLoopUI.renderWrongbook(courseId)}`;
    return { view: "practice", courseId, practiceMode: "wrongbook" };
  }

  function questionAnswer(question) {
    return text(question.answer_md || list(question.answer_keys).join("、"));
  }

  function answerStatus(question) {
    return text(question?.answer_status || question?.source_evidence?.answer_status);
  }

  function answerStatusLabel(question) {
    return {
      courseware_marked: "课件标示答案",
      calculated_reference: "公式复算参考 · 非教师公布",
      calibrated_reference: "校订参考 · 非评分细则",
      calibrated_reference_not_teacher_published: "校订参考 · 非教师公布",
      courseware_or_calibrated: "课程资料／校订参考",
      textbook_question_no_published_answer: "教材题未附答案",
      no_fixed_answer: "无固定答案",
    }[answerStatus(question)] || "参考解析";
  }

  function hasReference(question) {
    if (NO_ANSWER_STATUSES.has(answerStatus(question))) return false;
    return Boolean(questionAnswer(question).trim() || text(question.explanation_md).trim() || list(question.rubric_points).length);
  }

  function renderPracticeTypes(route, learn) {
    const courseId = route.courseId;
    const questions = list(learn.questions);
    const questionMap = new Map(questions.map((question) => [text(question.id), question]));
    const types = list(learn.question_types).map((type) => ({
      ...type,
      resolvedQuestions: [...new Set(list(type.question_ids).map(String))].map((id) => questionMap.get(id)).filter(Boolean),
    })).filter((type) => type.resolvedQuestions.length);
    const header = `<header class="learning-header"><div><span class="eyebrow">03 · 试题</span><h1>${escapeHtml(courseLabel(courseId))}</h1><p>${escapeHtml(learn.practice_note || "默认进入题型精讲；答案与解析直接显示，自测则一次只作答一题。")}</p></div></header>${practiceSubnav(courseId, "types")}`;
    if (!types.length) {
      dom.root.innerHTML = `${header}<div class="empty-state">当前课程没有带可靠答案或解析的精讲例题。未附答案的题目不会冒充精讲。</div>`;
      return { view: "practice", courseId, practiceMode: "types", typeId: "", questionId: "" };
    }

    const type = types.find((item) => item.id === route.typeId) || types[0];
    const typeQuestions = type.resolvedQuestions;
    const question = typeQuestions.find((item) => item.id === route.questionId) || typeQuestions[0];
    const questionIndex = typeQuestions.indexOf(question);
    const previous = typeQuestions[questionIndex - 1];
    const next = typeQuestions[questionIndex + 1];
    const profile = typeProfile(learn, type.id) || type;
    const steps = list(profile.steps);
    const pointMap = new Map(list(learn.review_points).map((point) => [text(point.id), point]));
    const relatedPoints = [...new Set(list(question.review_point_ids).map(String))].map((id) => pointMap.get(id)).filter(Boolean);
    const primarySource = primarySourceRef(question);
    const sourceAvailable = Boolean(primarySource);

    const typeLinks = types.map((item) => `<a class="type-button ${item.id === type.id ? "active" : ""}" href="${escapeHtml(routeHash({ view: "practice", courseId, practiceMode: "types", typeId: item.id, questionId: item.resolvedQuestions[0].id }))}"><span>${escapeHtml(item.title || item.id)}<small>${escapeHtml(item.short || "")}</small></span><span class="type-count">${item.resolvedQuestions.length}</span></a>`).join("");
    const typeOptions = types.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === type.id ? "selected" : ""}>${escapeHtml(item.title || item.id)}（${item.resolvedQuestions.length}）</option>`).join("");
    const exampleOptions = typeQuestions.map((item, index) => `<option value="${escapeHtml(item.id)}" ${item.id === question.id ? "selected" : ""}>例题 ${index + 1} · ${escapeHtml(plainSnippet(item.stem, 45))}</option>`).join("");

    dom.root.innerHTML = `${header}
      <div class="lesson-layout">
        <aside class="chapter-sidebar" aria-label="题型列表"><p class="sidebar-label">题型列表</p><div class="type-list desktop-type-list">${typeLinks}</div><select class="mobile-select" id="practice-type-select" aria-label="切换题型">${typeOptions}</select></aside>
        <main class="learning-stage">
          <section class="type-intro"><span class="eyebrow">真实题型步骤</span><h2>${escapeHtml(profile.title || type.title || type.id)}</h2><p>${escapeHtml(profile.description || type.description || "当前数据未提供题型说明。")}</p>${steps.length ? `<div class="type-method">${steps.map((step) => `<div class="type-step">${escapeHtml(step)}</div>`).join("")}</div>` : `<div class="note-box">当前题型没有提供步骤，不另行补写。</div>`}</section>
          <div class="document-picker"><label>当前例题<select id="example-select">${exampleOptions}</select></label><span class="document-meta">一次只渲染一个例题</span></div>
          <article class="example-card">
            <div class="example-head"><span class="example-position">${escapeHtml(question.chapter || "综合")} · 例题 ${questionIndex + 1} / ${typeQuestions.length}</span><span class="meta-chip">${escapeHtml(question.source_label || KIND_LABELS[question.kind] || "课程练习")}</span></div>
            <div class="example-body">
              <div class="question-stem prose" id="lesson-stem"></div>
              ${list(question.options).length ? `<div class="lesson-options">${list(question.options).map((option, index) => `<div class="lesson-option"><span class="option-key">${escapeHtml(option.key || String.fromCharCode(65 + index))}</span><div class="prose option-markdown"></div></div>`).join("")}</div>` : ""}
              <section class="answer-section"><h3>答案</h3><div class="answer-box prose" id="lesson-answer"></div></section>
              <section class="explanation-section"><h3>解析</h3><div class="prose" id="lesson-explanation"></div>${renderEvidencePanel(question, learn)}${textbookEvidenceBlock(question.textbook_evidence, true)}</section>
              <section class="lesson-section"><h3>关联知识点</h3>${relatedPoints.length ? `<div class="context-actions">${relatedPoints.map((point) => `<a class="knowledge-link" href="${escapeHtml(routeHash({ view: "review", courseId, pointId: point.id }))}">${escapeHtml(point.title)}</a>`).join("")}</div>` : `<p class="mapping-note">当前例题没有可靠关联知识点，明确保留为空，不按相似词强行配对。</p>`}</section>
            </div>
            <footer class="example-footer">
              ${previous ? `<a class="btn-ghost" href="${escapeHtml(routeHash({ view: "practice", courseId, practiceMode: "types", typeId: type.id, questionId: previous.id }))}">← 上一个例题</a>` : `<button class="btn-ghost" disabled>← 上一个例题</button>`}
              <span class="grow"></span>
              ${sourceAvailable ? `<button type="button" class="btn-secondary" id="lesson-source-button">回${escapeHtml(evidenceKindLabel(primarySource.kind))} · ${escapeHtml(evidencePageLabel(primarySource))}</button>` : ""}
              ${next ? `<a class="btn-primary" href="${escapeHtml(routeHash({ view: "practice", courseId, practiceMode: "types", typeId: type.id, questionId: next.id }))}">下一个例题 →</a>` : `<button class="btn-primary" disabled>下一个例题 →</button>`}
            </footer>
          </article>
        </main>
      </div>`;

    setMarkdown($("lesson-stem"), question.stem || question.title);
    setMarkdownMany(dom.root, ".option-markdown", list(question.options).map((option) => option.text));
    setMarkdown($("lesson-answer"), questionAnswer(question) || "当前例题未提供可靠答案。");
    setMarkdown($("lesson-explanation"), question.explanation_md || questionAnswer(question) || "当前例题未提供解析。");
    bindEvidencePanel(courseId, question);
    $("practice-type-select")?.addEventListener("change", (event) => {
      const selected = types.find((item) => item.id === event.target.value);
      if (selected) go({ view: "practice", courseId, practiceMode: "types", typeId: selected.id, questionId: selected.resolvedQuestions[0].id });
    });
    $("example-select")?.addEventListener("change", (event) => go({ view: "practice", courseId, practiceMode: "types", typeId: type.id, questionId: event.target.value }));
    if (sourceAvailable) $("lesson-source-button")?.addEventListener("click", async (event) => {
      event.currentTarget.disabled = true;
      const target = await resolveEvidenceRoute(courseId, primarySource).catch(() => null);
      if (target) go(target);
      else {
        toast("没有找到可靠匹配的资料物理页");
        event.currentTarget.disabled = false;
      }
    });
    return { view: "practice", courseId, practiceMode: "types", typeId: type.id, questionId: question.id };
  }

  // ------------------------------ 一次一题自测 ------------------------------

  function answerKeys(question) {
    return list(question?.answer_keys).map((key) => text(key).trim()).filter(Boolean);
  }

  function isAutoGradable(question) {
    return !NO_ANSWER_STATUSES.has(answerStatus(question))
      && ["single", "multi", "judge"].includes(question?.kind)
      && list(question?.options).length > 0
      && answerKeys(question).length > 0;
  }

  function normalizedAnswers(values) {
    return list(values).map((value) => text(value).trim().toLocaleUpperCase().replace(/\s+/g, "")).sort();
  }

  function selfStorageKey(courseId, set, chapter, question) {
    return [courseId, set.mode || set.id, chapter.chapter_id, question.id].map(text).join("/");
  }

  function selfAnswerReference(question) {
    const rubric = list(question.rubric_points).map((item) => `- ${text(item.text)}${item.points ? `（${item.points} 分）` : ""}`).join("\n");
    return [questionAnswer(question), rubric ? `**采分点**\n${rubric}` : ""].filter((part) => part.trim()).join("\n\n");
  }

  async function renderSelfTest(route, learn, version) {
    const courseId = route.courseId;
    const index = await loadSelfIndex(courseId);
    if (version !== state.renderVersion) return null;
    const sets = list(index.sets).filter((set) => list(set.chapters).length);
    const header = `<header class="learning-header"><div><span class="eyebrow">03 · 试题 / 核心题先作答</span><h1>${escapeHtml(courseLabel(courseId))}</h1><p>默认一次一道核心题。先留下真实首答；核对后才显示对应复习点与原页。作答仅保存在本机。</p></div></header>${practiceSubnav(courseId, "self")}`;
    if (!sets.length) {
      dom.root.innerHTML = `${header}<div class="self-test-shell"><div class="empty-state">当前课程没有可分片加载的自测题。</div></div>`;
      return { view: "practice", courseId, practiceMode: "self", selfMode: "", chapterId: "", questionId: "" };
    }

    const requestedMode = selfModeAlias(route.selfMode, courseId);
    const set = sets.find((item) => text(item.mode || item.id) === requestedMode) || sets[0];
    const chapterMeta = list(set.chapters).find((item) => item.id === route.chapterId) || set.chapters[0];
    const chapter = await loadSelfChapter(courseId, set, chapterMeta);
    if (version !== state.renderVersion) return null;
    state.selfTestData = { set, chapters: [chapter] };
    const questions = chapter.questions;
    if (!questions.length) {
      dom.root.innerHTML = `${header}<div class="self-test-shell"><div class="empty-state">当前章节没有自测题，请切换章节。</div></div>`;
      return { view: "practice", courseId, practiceMode: "self", selfMode: set.mode || set.id, chapterId: chapterMeta.id, questionId: "" };
    }
    const question = questions.find((item) => text(item.id) === route.questionId) || questions[0];
    const questionIndex = questions.indexOf(question);
    const previous = questions[questionIndex - 1];
    const next = questions[questionIndex + 1];
    const canonicalBase = { view: "practice", courseId, practiceMode: "self", selfMode: set.mode || set.id, chapterId: chapterMeta.id };
    const storageKey = selfStorageKey(courseId, set, chapter, question);
    const options = list(question.options);
    const selected = list(state.progress.selftest.answers[storageKey]).map(String);
    const draft = text(state.progress.selftest.drafts[storageKey]);
    const check = state.progress.selftest.checks[storageKey];
    const checked = Boolean(check && typeof check.correct === "boolean");
    const savedAt = state.progress.selftest.saved[storageKey];
    const auto = isAutoGradable(question);
    const loopDetails = {
      courseId, setMode: set.mode || set.id, chapterId: chapterMeta.id, question,
      objective: auto, sourceKind: set.kind || question.source_kind || "unknown",
    };
    const noAnswer = NO_ANSWER_STATUSES.has(answerStatus(question));
    const reference = hasReference(question);
    const revealed = state.selfRevealed.has(storageKey);
    const showReference = (auto && checked) || (!auto && revealed && reference);
    const truth = answerKeys(question);
    const relatedPoints = list(question.review_point_ids).map((pointId) => list(learn.review_points).find((point) => point.id === pointId)).filter(Boolean);
    const questionPrimarySource = primarySourceRef(question);
    const primarySource = questionPrimarySource || relatedPoints.map((point) => primarySourceRef(point)).find(Boolean) || null;
    const sourceViaReview = !questionPrimarySource && Boolean(primarySource);
    const sourceAvailable = Boolean(primarySource);
    const feedbackUnlocked = Boolean((auto && checked) || (!auto && revealed) || (noAnswer && savedAt));
    const repairAvailable = list(state.loopStore.loop.wrongBook[storageKey]?.reviewPointIds).length > 0 && Boolean(state.loopStore.loop.wrongBook[storageKey]?.open);
    const coreSetOptions = sets.filter((item) => item.core).map((item) => `<option value="${escapeHtml(item.mode || item.id)}" ${item === set ? "selected" : ""}>${escapeHtml(item.title || item.mode || item.id)}（${item.count || 0}）</option>`).join("");
    const extraSetOptions = sets.filter((item) => !item.core).map((item) => `<option value="${escapeHtml(item.mode || item.id)}" ${item === set ? "selected" : ""}>${escapeHtml(item.title || item.mode || item.id)}（${item.count || 0}）</option>`).join("");
    const setOptions = `${coreSetOptions}${extraSetOptions ? `<optgroup label="按需补充 · 非默认主链">${extraSetOptions}</optgroup>` : ""}`;
    const chapterOptions = set.chapters.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === chapterMeta.id ? "selected" : ""}>${escapeHtml(item.title || item.id)}（${item.count || 0}）</option>`).join("");
    const optionHtml = options.map((option, optionIndex) => {
      const key = text(option.key || String.fromCharCode(65 + optionIndex));
      const isSelected = selected.includes(key);
      let statusClass = "";
      if (checked && auto) {
        if (truth.includes(key)) statusClass = " correct";
        else if (isSelected) statusClass = " incorrect";
      }
      return `<button type="button" class="interactive-option${isSelected ? " selected" : ""}${statusClass}" data-self-option="${optionIndex}" aria-pressed="${isSelected}"><span class="option-key">${escapeHtml(key)}</span><div class="prose self-option-markdown"></div></button>`;
    }).join("");

    let resultHtml = "";
    if (noAnswer) {
      resultHtml += `<div class="no-answer-note">${answerStatus(question) === "no_fixed_answer" ? "本题没有固定知识答案，只保存你的选择或作答，不判对错。" : "教材此题未附公布答案。只保存作答并提供回资料核对，不自动判分，也不把生成内容当作教材答案。"}</div>`;
    }
    if (checked && auto) {
      const calculated = answerStatus(question) === "calculated_reference";
      resultHtml += `<div class="answer-box self-test-result"><h4>${check.correct ? (calculated ? "与复算参考一致" : "回答正确") : (calculated ? "与复算参考不一致" : "回答有误")}</h4><p>你的作答：${escapeHtml(selected.join("、") || "未作答")}；${calculated ? "复算参考" : "参考答案"}：${escapeHtml(truth.join("、"))}</p></div>`;
    }
    if (showReference) {
      resultHtml += `<section class="answer-section"><h3>${auto ? "答案与解析" : "参考答案与解析"}</h3><div class="answer-box prose" id="self-reference-answer"></div><div class="explanation-section prose" id="self-reference-explanation"></div></section>`;
    }
    resultHtml += window.StudyLoopUI.selfTestControls(loopDetails, Boolean(showReference && savedAt));
    if (feedbackUnlocked) {
      resultHtml += `<section class="question-return-panel"><h3>从作答结果决定下一步</h3><p>${repairAvailable ? "本题已留下失败证据：先沿已核验映射补漏，再回原题独立再测；补漏不会自动清错题。" : "可回对应点核对；随后关上答案，从空白重新作答。没有已核验映射时不猜测。"}</p><div class="question-return-links">
        ${repairAvailable ? `<a class="btn-primary" href="#review/${encodeURIComponent(courseId)}/queue/repair">按本次失败先补漏</a><a class="btn-secondary" href="#practice/${encodeURIComponent(courseId)}/wrongbook">补漏后回原题再测</a>` : ""}
        ${relatedPoints.map((point) => `<a class="btn-secondary" href="${escapeHtml(window.StudyLoopUI.reviewPointRoute(courseId, point.id))}">回复习点 · ${escapeHtml(point.title)}</a>`).join("")}
        ${sourceAvailable ? `<button type="button" class="btn-secondary" id="self-source">${sourceViaReview ? "回复习点所引" : "回"}${escapeHtml(evidenceKindLabel(primarySource.kind))} · ${escapeHtml(evidencePageLabel(primarySource))}</button>` : `<button type="button" class="btn-secondary" disabled>无可靠原页映射 · 不猜页</button>`}
        ${reference || checked ? `<button type="button" class="btn-ghost" id="self-reattempt">清空本题作答，闭上答案再答</button>` : ""}
      </div></section>`;
    } else {
      resultHtml += `<p class="mapping-note">先独立作答。提交判分，或保存后揭示参考，才会显示本题对应复习点和原页。</p>`;
    }
    resultHtml += `<p class="muted small" id="self-save-status">${savedAt ? "作答已保存在本机浏览器；独立自评不会冒充教师评分。" : options.length && selected.length || draft ? "当前作答已写入本地草稿；点击保存可标记完成。" : "尚未保存本题作答。"}</p>`;

    dom.root.innerHTML = `${header}<div class="self-test-shell">
      <div class="self-test-controls">
        <label class="compact-field">题集<select id="self-set-select">${setOptions}</select></label>
        <label class="compact-field">章节<select id="self-chapter-select">${chapterOptions}</select></label>
      </div>
      ${set.note ? `<div class="note-box">${escapeHtml(set.note)}</div>` : ""}
      <p class="self-test-progress">本章第 ${questionIndex + 1} / ${questions.length} 题 · ${escapeHtml(KIND_LABELS[question.kind] || question.kind || "练习")} · 只显示当前题</p>
      <article class="example-card">
        <div class="example-head"><span class="example-position">${escapeHtml(question.chapter || chapterMeta.title)}</span>${question.code ? `<span class="meta-chip">${escapeHtml(question.code)}</span>` : ""}<span class="meta-chip">${escapeHtml(answerStatusLabel(question))} · ${auto ? "提交后核对" : "不自动判分"}</span></div>
        <div class="example-body">
          ${question.answer_boundary ? `<p class="answer-boundary">${escapeHtml(question.answer_boundary)}</p>` : ""}
          ${question.header ? `<p class="muted small">${escapeHtml(plainSnippet(question.header, 180))}</p>` : ""}
          <div class="question-stem prose" id="self-stem"></div>
          ${options.length ? `<div class="lesson-options" id="self-options">${optionHtml}</div>` : `<label class="compact-field" for="self-draft">你的作答<textarea class="answer-draft" id="self-draft" placeholder="在这里写下答案；内容只保存在本机。">${escapeHtml(draft)}</textarea></label>`}
          <div class="self-test-actions">
            ${auto ? `<button type="button" class="btn-primary" id="self-submit">提交并判分</button>` : `<button type="button" class="btn-primary" id="self-save">保存作答</button>`}
            ${!auto && reference ? `<button type="button" class="btn-secondary" id="self-reveal">${revealed ? "收起参考解析" : "查看参考解析"}</button>` : ""}
          </div>
          ${resultHtml}
        </div>
        <footer class="example-footer">
          ${previous ? `<a class="btn-ghost" href="${escapeHtml(routeHash({ ...canonicalBase, questionId: previous.id }))}">← 上一题</a>` : `<button class="btn-ghost" disabled>← 上一题</button>`}
          <span class="grow"></span>
          ${next ? `<a class="btn-primary" href="${escapeHtml(routeHash({ ...canonicalBase, questionId: next.id }))}">下一题 →</a>` : `<button class="btn-primary" disabled>下一题 →</button>`}
        </footer>
      </article>
    </div>`;

    setMarkdown($("self-stem"), question.stem || question.title);
    setMarkdownMany(dom.root, ".self-option-markdown", options.map((option) => option.text));
    if (showReference) {
      setMarkdown($("self-reference-answer"), selfAnswerReference(question) || "见解析。");
      setMarkdown($("self-reference-explanation"), question.explanation_md || selfAnswerReference(question) || "当前题未提供解析。");
    }

    $("self-set-select")?.addEventListener("change", (event) => {
      const selectedSet = sets.find((item) => text(item.mode || item.id) === event.target.value);
      if (selectedSet) go({ view: "practice", courseId, practiceMode: "self", selfMode: selectedSet.mode || selectedSet.id, chapterId: selectedSet.chapters[0].id, questionId: "" });
    });
    $("self-chapter-select")?.addEventListener("change", (event) => go({ ...canonicalBase, chapterId: event.target.value, questionId: "" }));

    dom.root.querySelectorAll("[data-self-option]").forEach((button) => {
      button.addEventListener("click", () => {
        const option = options[Number(button.dataset.selfOption)];
        if (!option) return;
        const key = text(option.key || String.fromCharCode(65 + Number(button.dataset.selfOption)));
        let nextAnswers;
        if (question.kind === "multi") {
          nextAnswers = selected.includes(key) ? selected.filter((item) => item !== key) : [...selected, key];
        } else {
          nextAnswers = [key];
        }
        state.progress.selftest.answers[storageKey] = nextAnswers;
        state.progress.selftest.answerTimes[storageKey] = Date.now();
        delete state.progress.selftest.checks[storageKey];
        delete state.progress.selftest.saved[storageKey];
        state.selfRevealed.delete(storageKey);
        saveProgress();
        renderCurrentRoute({ quiet: true });
      });
    });

    $("self-draft")?.addEventListener("input", (event) => {
      state.progress.selftest.drafts[storageKey] = event.target.value;
      state.progress.selftest.draftTimes[storageKey] = Date.now();
      delete state.progress.selftest.checks[storageKey];
      delete state.progress.selftest.saved[storageKey];
      saveProgress();
      const status = $("self-save-status");
      if (status) status.textContent = "草稿已自动保存在本机；点击“保存作答”可标记完成。";
    });

    $("self-submit")?.addEventListener("click", () => {
      const current = list(state.progress.selftest.answers[storageKey]);
      if (!current.length) {
        toast("请先选择答案，再提交判分");
        return;
      }
      const correct = JSON.stringify(normalizedAnswers(current)) === JSON.stringify(normalizedAnswers(truth));
      state.progress.selftest.checks[storageKey] = { correct, answers: current, checkedAt: Date.now() };
      state.progress.selftest.saved[storageKey] = Date.now();
      window.StudyLoopUI.recordSelfTestAttempt({ ...loopDetails, correct, verification: "answer_key" });
      saveProgress();
      renderCurrentRoute({ quiet: true });
    });

    $("self-save")?.addEventListener("click", () => {
      const textarea = $("self-draft");
      const hasIndependentAnswer = textarea ? Boolean(textarea.value.trim()) : list(state.progress.selftest.answers[storageKey]).length > 0;
      if (!hasIndependentAnswer) {
        toast("请先留下非空的独立作答；空白保存不能用于揭示参考或判分");
        return;
      }
      if (textarea) {
        state.progress.selftest.drafts[storageKey] = textarea.value;
        state.progress.selftest.draftTimes[storageKey] = Date.now();
      }
      state.progress.selftest.saved[storageKey] = Date.now();
      window.StudyLoopUI.recordSelfTestAttempt({ ...loopDetails, correct: null, verification: "none" });
      saveProgress();
      toast("独立作答已保存；现在可揭示参考并自评");
      renderCurrentRoute({ quiet: true });
    });

    $("self-reveal")?.addEventListener("click", () => {
      if (!state.selfRevealed.has(storageKey) && !state.progress.selftest.saved[storageKey]) {
        toast("请先保存独立作答，再揭示参考；未作答不自动算错");
        return;
      }
      if (state.selfRevealed.has(storageKey)) state.selfRevealed.delete(storageKey);
      else {
        state.selfRevealed.add(storageKey);
        state.loopStore.appendEvent({
          id: `selftest-reveal:${storageKey}:${Date.now()}`, at: new Date().toISOString(),
          type: "answer_revealed", courseId, itemId: question.id, itemType: "question",
          detail: `${loopDetails.sourceKind}/${answerStatus(question) || "unknown"}`,
        });
      }
      renderCurrentRoute({ quiet: true });
    });

    $("self-reattempt")?.addEventListener("click", () => {
      if (!window.confirm("清空本题当前作答并从空白再答？已经记录的首答、自评和错题历史不会删除。")) return;
      for (const bucket of ["answers", "drafts", "checks", "saved", "answerTimes", "draftTimes"]) {
        delete state.progress.selftest[bucket][storageKey];
      }
      state.selfRevealed.delete(storageKey);
      saveProgress();
      renderCurrentRoute({ quiet: true });
    });

    if (sourceAvailable) $("self-source")?.addEventListener("click", async (event) => {
      event.currentTarget.disabled = true;
      try {
        const target = await resolveEvidenceRoute(courseId, primarySource);
        if (!target) throw new Error("没有找到可靠匹配的资料物理页，请从资料章节手动核对");
        if (relatedPoints[0] && !target.pointId) target.pointId = relatedPoints[0].id;
        go(target);
      } catch (error) {
        toast(error.message || "无法定位资料页");
        event.currentTarget.disabled = false;
      }
    });
    return { ...canonicalBase, questionId: question.id };
  }

  // ------------------------------ 证据与搜索结果的精确回链 ------------------------------

  function normalizedChapterTitle(value) {
    return text(value).toLocaleLowerCase()
      .replace(/第\s*\d+\s*章/g, "")
      .replace(/[\s·（）()\-—_、，。：:]/g, "")
      .replace(/\d+题/g, "");
  }

  function orderedEvidenceChapters(index, evidence) {
    const chapters = list(index.chapters);
    const merged = mergedEvidence(evidence);
    const hints = [merged.doc_key, merged.pdf_name, merged.rel_dir].filter(Boolean).map(String);
    const chapterTitle = normalizedChapterTitle(merged.chapter);
    return chapters.map((chapter, position) => {
      let score = 0;
      if (chapter.id === merged.chapter_id) score += 100;
      if (merged.chapter_num !== null && merged.chapter_num !== undefined && merged.chapter_num !== ""
        && Number.isInteger(Number(merged.chapter_num)) && Number(merged.chapter_num) === position) score += 35;
      if (list(chapter.docs).some((doc) => hints.some((hint) => docMatchStrength(hint, {}, doc) > 0))) score += 30;
      const candidateTitle = normalizedChapterTitle(chapter.title);
      if (chapterTitle && candidateTitle && (chapterTitle.includes(candidateTitle) || candidateTitle.includes(chapterTitle))) score += 45;
      return { chapter, score, position };
    }).sort((a, b) => b.score - a.score || a.position - b.position).map((item) => item.chapter);
  }

  async function resolveEvidenceRoute(courseId, evidence) {
    const physicalPage = evidencePage(evidence);
    if (!physicalPage) return null;
    const index = await loadMaterialIndex(courseId);
    const merged = mergedEvidence(evidence);
    const hints = [merged.doc_key, merged.pdf_name, merged.rel_dir].filter(Boolean).map(String);
    const matches = [];
    for (const chapterMeta of orderedEvidenceChapters(index, merged)) {
      const chapter = await loadMaterialChapter(courseId, chapterMeta);
      for (let docIndex = 0; docIndex < chapter.docs.length; docIndex += 1) {
        const doc = chapter.docs[docIndex];
        const docMeta = chapterMeta.docs?.[docIndex] || {};
        const strength = hints.length ? Math.max(...hints.map((hint) => docMatchStrength(hint, doc, docMeta))) : 1;
        if (!strength) continue;
        const page = findPage(doc, physicalPage, false);
        if (!page) continue;
        const context = { index, chapterMeta, chapter, doc, docMeta, page };
        const route = sourceRouteFor(context, page);
        const exactChapter = merged.chapter_id && chapterMeta.id === merged.chapter_id;
        // 同一教材按章拆册时 rel_dir 会重复；明确 chapter_id 与文档身份共同确定目标。
        // 仍收齐全部候选：同章同等级有多个目标时继续失败关闭，而不是取第一个。
        matches.push({ strength: strength + (exactChapter ? 10 : 0), route });
      }
    }
    if (!matches.length) return null;
    const bestStrength = Math.max(...matches.map((match) => match.strength));
    const best = matches.filter((match) => match.strength === bestStrength);
    // 即使重复数据生成相同路由，也说明来源身份不唯一；不能用 Map 去重后假装无歧义。
    if (best.length !== 1) return null;
    const selection = best[0];
    const route = { ...selection.route };
    if (isPageEvidence(evidence) && evidence.id) {
      route.evidenceId = evidence.id;
      if (evidence.owner_type === "review_point" && evidence.owner_id) route.pointId = evidence.owner_id;
    }
    // 页映射已随证据唯一解析；调用方只有在 PDF URL 与 PDF 页号均存在时才能直接打开。
    // 找不到映射时不猜测页号，继续进入资料页显示明确的失败原因。
    return route;
  }

  function sameLocalResource(left, right) {
    const a = localResourceUrl(left);
    const b = localResourceUrl(right);
    return !a || !b || a === b;
  }

  async function resolveSourceSearchRecord(record) {
    const target = record.target || {};
    const courseId = target.course || record.c;
    const physicalPage = Number(target.page);
    const documentId = text(target.doc);
    const chapterIdentity = text(target.chapter_id || target.ch);
    if (!isKnownCourse(courseId) || !Number.isInteger(physicalPage) || physicalPage < 1 || !documentId || !chapterIdentity) return null;
    const index = await loadMaterialIndex(courseId);
    const chapters = list(index.chapters);
    const numericChapter = Number(chapterIdentity);
    const preferred = chapters.filter((chapter, position) => chapter.id === chapterIdentity
      || (!target.chapter_id && Number.isInteger(numericChapter) && position === numericChapter));
    // 文档、章节、物理页缺一不可；身份失效时不退回全课程猜测。
    if (preferred.length !== 1) return null;
    const chapterMeta = preferred[0];
    const chapter = await loadMaterialChapter(courseId, chapterMeta);
    const matches = [];
    for (let docIndex = 0; docIndex < chapter.docs.length; docIndex += 1) {
      const doc = chapter.docs[docIndex];
      const docMeta = chapterMeta.docs?.[docIndex] || {};
      if (!docKeys(doc, docMeta).has(documentId)) continue;
      const page = findPage(doc, physicalPage, false);
      if (!page || !sameLocalResource(record.img || target.img_url, page.img_url)) continue;
      matches.push(sourceRouteFor({ index, chapterMeta, chapter, doc, docMeta, page }, page));
    }
    return matches.length === 1 ? matches[0] : null;
  }

  async function resolvePracticeSearchRecord(record) {
    const target = record.target || {};
    const courseId = target.course || record.c;
    const questionId = text(target.qid);
    if (!isKnownCourse(courseId) || !questionId) return null;
    await loadLearn(courseId);
    const index = await loadSelfIndex(courseId);
    const mode = selfModeAlias(target.mode);
    const sets = list(index.sets).filter((set) => text(set.mode || set.id) === mode);
    for (const set of sets) {
      for (const chapterMeta of list(set.chapters)) {
        const chapter = await loadSelfChapter(courseId, set, chapterMeta);
        const question = chapter.questions.find((item) => text(item.id) === questionId);
        if (question) {
          return { view: "practice", courseId, practiceMode: "self", selfMode: set.mode || set.id, chapterId: chapterMeta.id, questionId: question.id };
        }
      }
    }
    return null;
  }

  // ------------------------------ 按需搜索 ------------------------------

  function clearSearch(message = "输入关键词后加载索引；打开首页不会下载全文 OCR。") {
    state.searchVisibleResults = [];
    dom.searchResults.replaceChildren();
    dom.searchStatus.textContent = message;
  }

  function searchSnippet(record, query) {
    const content = text(record.text || record.title);
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const position = content.toLocaleLowerCase().indexOf(normalizedQuery);
    if (position < 0) return plainSnippet(content, 145);
    const start = Math.max(0, position - 45);
    const end = Math.min(content.length, position + normalizedQuery.length + 90);
    return `${start ? "…" : ""}${content.slice(start, end).replace(/\s+/g, " ")}${end < content.length ? "…" : ""}`;
  }

  function searchScore(record, query) {
    const title = text(record.title).toLocaleLowerCase();
    const content = text(record.text).toLocaleLowerCase();
    const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.every((term) => title.includes(term) || content.includes(term))) return -1;
    let score = title.includes(query.toLocaleLowerCase()) ? 20 : 0;
    if (title.startsWith(query.toLocaleLowerCase())) score += 15;
    for (const term of terms) score += title.includes(term) ? 5 : 1;
    return score;
  }

  async function executeSearch(version) {
    const query = dom.searchInput.value.trim();
    if (version !== state.searchVersion) return;
    if (!query) {
      clearSearch();
      return;
    }
    const scope = dom.searchScope.value;
    const kind = dom.searchKind.value;
    const ids = scope === "core" ? coreIds() : [state.route?.courseId || defaultCourseId()];
    dom.searchStatus.textContent = `正在按需加载 ${ids.length} 门课程的搜索分片…`;
    const settled = await Promise.allSettled(ids.map((id) => loadSearchShard(id)));
    // 旧请求即使最后完成，也不能覆盖新查询或已经清空的搜索框。
    if (version !== state.searchVersion || query !== dom.searchInput.value.trim()) return;
    const currentScope = dom.searchScope.value;
    const currentKind = dom.searchKind.value;
    if (scope !== currentScope || kind !== currentKind) return;

    const records = [];
    let failed = 0;
    settled.forEach((result, index) => {
      if (result.status === "fulfilled") {
        for (const record of result.value) {
          if ((record.c || record.target?.course) === ids[index]) records.push(record);
        }
      } else {
        failed += 1;
      }
    });
    const matches = records.filter((record) => (kind === "all" || record.t === kind))
      .map((record) => ({ record, score: searchScore(record, query) }))
      .filter((item) => item.score >= 0)
      .sort((a, b) => b.score - a.score || text(a.record.title).localeCompare(text(b.record.title), "zh-CN"));
    const visible = matches.slice(0, 80);
    state.searchVisibleResults = visible.map((item) => item.record);
    const kindNames = { source: "资料原页", review: "复习点", practice: "一次一题自测" };
    dom.searchResults.innerHTML = visible.map(({ record }, index) => {
      const course = record.target?.course || record.c;
      return `<button type="button" class="search-result" data-search-result="${index}"><span class="search-result-meta"><span>${escapeHtml(courseLabel(course))}</span><span>${escapeHtml(kindNames[record.t] || record.t || "学习记录")}</span></span><strong>${escapeHtml(record.title || "未命名记录")}</strong><p>${escapeHtml(searchSnippet(record, query))}</p></button>`;
    }).join("");
    const suffix = failed ? `；${failed} 门课程分片加载失败` : "";
    dom.searchStatus.textContent = matches.length
      ? `找到 ${matches.length} 条，显示前 ${visible.length} 条${suffix}。资料结果将校验并回到原物理页。`
      : `当前范围没有匹配结果${suffix}。`;
  }

  function scheduleSearch() {
    const version = ++state.searchVersion;
    clearTimeout(state.searchTimer);
    if (!dom.searchInput.value.trim()) {
      clearSearch();
      return;
    }
    dom.searchStatus.textContent = "等待输入完成…";
    state.searchTimer = window.setTimeout(() => executeSearch(version), 180);
  }

  function openSearch() {
    if (!dom.searchDialog.open) dom.searchDialog.showModal();
    closeSidebar();
    const currentOption = dom.searchScope.querySelector('option[value="current"]');
    if (currentOption) currentOption.textContent = `当前课程 · ${courseLabel(state.route?.courseId || defaultCourseId())}`;
    if (!dom.searchInput.value.trim()) clearSearch();
    else scheduleSearch();
    window.setTimeout(() => dom.searchInput.focus(), 0);
  }

  async function openSearchResult(index) {
    const record = state.searchVisibleResults[index];
    if (!record) return;
    dom.searchStatus.textContent = "正在校验目标并定位原内容…";
    try {
      let route = null;
      if (record.t === "source") {
        route = await resolveSourceSearchRecord(record);
      } else if (record.t === "review") {
        const courseId = record.target?.course || record.c;
        const pointId = text(record.target?.point);
        const learn = await loadLearn(courseId);
        if (list(learn.review_points).some((point) => point.id === pointId)) {
          route = { view: "review", courseId, pointId };
        }
      } else if (record.t === "practice") {
        route = await resolvePracticeSearchRecord(record);
      }
      if (!route) throw new Error(record.t === "source" ? "未能精确匹配原物理页，已拒绝跳到其他页面" : "目标记录已不在当前课程数据中");
      dom.searchDialog.close();
      go(route);
    } catch (error) {
      dom.searchStatus.textContent = error.message || "目标定位失败";
      toast(error.message || "目标定位失败");
    }
  }

  // ------------------------------ 事件与启动 ------------------------------

  function bindEvents() {
    document.querySelectorAll("[data-view]").forEach((button) => {
      button.addEventListener("click", () => goView(button.dataset.view));
    });
    dom.courseList?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-course-id]");
      if (button) goCourse(button.dataset.courseId);
    });
    dom.menuButton?.addEventListener("click", () => {
      const open = !document.body.classList.contains("sidebar-open");
      document.body.classList.toggle("sidebar-open", open);
      dom.menuButton.setAttribute("aria-expanded", String(open));
      dom.scrim.hidden = !open;
    });
    dom.scrim?.addEventListener("click", closeSidebar);
    dom.searchButton?.addEventListener("click", openSearch);
    dom.searchClose?.addEventListener("click", () => dom.searchDialog.close());
    dom.searchInput?.addEventListener("input", scheduleSearch);
    dom.searchScope?.addEventListener("change", scheduleSearch);
    dom.searchKind?.addEventListener("change", scheduleSearch);
    dom.searchResults?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-search-result]");
      if (button) void openSearchResult(Number(button.dataset.searchResult));
    });
    dom.searchDialog?.addEventListener("close", () => {
      state.searchVersion += 1;
      clearTimeout(state.searchTimer);
    });
    dom.pageDialogClose?.addEventListener("click", () => dom.pageDialog.close());
    dom.pageDialog?.addEventListener("close", () => {
      dom.pageDialogImage.removeAttribute("src");
      dom.pageDialogImage.alt = "放大的资料原页";
    });
    document.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === "k") {
        event.preventDefault();
        openSearch();
        return;
      }
      if (event.key === "Escape") {
        closeSidebar();
        return;
      }
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey
          || event.repeat || state.route?.view !== "review" || document.querySelector("dialog[open]")) return;
      const target = event.target;
      if (target instanceof Element && (target.isContentEditable
          || target.closest("input, textarea, select, [contenteditable='true'], [role='textbox']"))) return;
      if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
        const direction = event.key === "ArrowLeft" ? "previous" : "next";
        const link = document.querySelector(`a[data-review-step="${direction}"]`);
        if (!link) return;
        event.preventDefault();
        go(link.getAttribute("href"));
        return;
      }
      // 复习点主操作同样可键盘完成：空格显示/遮挡，O 回原页，数字键按揭示后的评分按钮。
      // 只有空格需要避开按钮/链接焦点（原生激活已等价于点击）；O 与数字键没有这种冲突，
      // 因此鼠标点过“显示讲解”后不按 Tab、直接按 O 或数字评分也必须生效。
      const onNativeControl = target instanceof Element && Boolean(target.closest("button, a"));
      if ((event.key === " " || event.code === "Space") && !onNativeControl) {
        const toggle = $("recall-toggle");
        if (!toggle) return;
        event.preventDefault();
        toggle.click();
        return;
      }
      if (event.key.toLocaleLowerCase() === "o") {
        const sourceButton = $("review-source-button");
        if (!sourceButton) return;
        event.preventDefault();
        sourceButton.click();
        return;
      }
      if (/^[1-4]$/.test(event.key)) {
        const ratingButton = document.querySelector(`[data-loop-action="rate-review"][data-rating="${event.key}"]`);
        if (!ratingButton) return;
        event.preventDefault();
        ratingButton.click();
      }
    });
    window.addEventListener("hashchange", () => renderCurrentRoute());
    window.addEventListener("online", updateConnectionStatus);
    window.addEventListener("offline", updateConnectionStatus);
  }

  async function boot() {
    updateReleaseBadge();
    void loadReleaseVersion();
    state.loopStore = new window.StudyLoopStore.LearningStore({
      getPublic: () => ({
        schemaVersion: 1,
        courseId: state.route?.courseId || defaultCourseId(),
        chapterByCourse: {},
        progress: state.progress,
        updatedAt: state.progress.updatedAt || "",
      }),
      setPublic: (value, options) => {
        state.progress = loadProgress(value?.progress || value || {});
        saveProgress(options);
      },
      onStatus: updateConnectionStatus,
    });
    bindEvents();
    updateConnectionStatus();
    try {
      const configPromise = fetchJson("./data/learning/config.json");
      const storeReady = state.loopStore.init();
      // 正式清单、当前课程与资料索引同时启动；首屏无需等待清单先返回。
      const remoteManifest = fetchJson("./data/learn/manifest.json").then((manifest) => {
        state.manifest = manifest;
        if (!courseIds().length) throw new Error("学习清单中没有可用课程");
        if (state.route && !["dashboard", "wrongbook"].includes(state.route.view) && !isKnownCourse(state.route.courseId)) throw new Error("当前课程已不在学习清单中");
        renderCourseList();
        updateConnectionStatus();
        return manifest;
      });
      const explicitInitial = parseHash();
      // 普通打开总先回答“现在做什么”；显式深链与刷新仍恢复原目标，导航内另保留各课程位置。
      let initial = explicitInitial || homeRoute(defaultCourseId());
      const needsCourse = initial && !["dashboard", "wrongbook"].includes(initial.view);
      if (!initial || (needsCourse && !isKnownCourse(initial.courseId))) initial = homeRoute(defaultCourseId());
      window.history.replaceState(null, "", routeHash(initial));
      state.route = initial;
      renderCourseList();
      updateConnectionStatus();
      // 默认资料页的首章 URL 属于固定发布契约，可与索引并行预取；真正渲染前
      // 仍由正式资料索引确认章、文档和物理页，不能凭预取结果猜文档。
      if (initial.view === "source" && !initial.chapterId) {
        const first = manifestCourse(initial.courseId)?.first_material_chapter;
        if (first) void loadMaterialChapter(initial.courseId, first).catch(() => null);
      }
      const [learningConfig] = await Promise.all([configPromise, storeReady]);
      state.loopConfig = learningConfig;
      window.StudyLoopUI.init(loopContext(), learningConfig);
      await Promise.all([renderCurrentRoute(), remoteManifest]);
    } catch (error) {
      renderError(error);
      if (dom.status) dom.status.textContent = "学习数据未就绪 · 进度仍只保存在本机";
    }
  }

  function registerOfflineWorker() {
    if (!("serviceWorker" in navigator) || !/^https?:$/.test(window.location.protocol)) return;
    navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch((error) => {
      state.offlineWorkerScheduled = false;
      console.warn("离线缓存未启用，联网学习不受影响", error);
    });
  }

  async function scheduleOfflineWorkerAfterFirstContent(route) {
    if (state.offlineWorkerScheduled || !("serviceWorker" in navigator) || !/^https?:$/.test(window.location.protocol)) return;
    state.offlineWorkerScheduled = true;
    // 离线安装让位给首个学习内容；资料首屏还须先给首图一次完成/失败的机会。
    if (route?.view === "source") {
      const image = $("source-page-image");
      if (image && !image.complete) {
        await new Promise((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            window.clearTimeout(timer);
            resolve();
          };
          const timer = window.setTimeout(finish, 8000);
          image.addEventListener("load", finish, { once: true });
          image.addEventListener("error", finish, { once: true });
        });
      }
      if (image?.complete && image.naturalWidth > 0 && typeof image.decode === "function") {
        try { await image.decode(); } catch (_) { /* 首图失败不阻塞文本学习与离线安装。 */ }
      }
    }
    const start = () => registerOfflineWorker();
    if ("requestIdleCallback" in window) window.requestIdleCallback(start, { timeout: 1800 });
    else window.setTimeout(start, 500);
  }

  void boot();
})();
