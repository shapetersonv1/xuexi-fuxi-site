/* 学习事件存储：浏览器始终可用；本机服务存在时再执行非破坏性磁盘合并。 */
(function (global) {
  "use strict";
  const LOOP_KEY = "daoshengyi_learning_loop_v1";
  const LEGACY_KEY = "daoshengyi_study_studio_v3";
  const ENVELOPE_SCHEMA = "daoshengyi.learning-envelope.v1";

  function parseStorage(key, fallback) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (_) { return fallback; }
  }
  function download(name, text, type) {
    const blob = new Blob([text], { type: type || "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob); const anchor = document.createElement("a");
    anchor.href = url; anchor.download = name; document.body.appendChild(anchor); anchor.click(); anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function isLocalHost() { return ["127.0.0.1", "localhost", "::1"].includes(location.hostname); }
  function mergeLegacy(local, remote) {
    if (global.StudyProgress) return global.StudyProgress.mergeProgress(local || {}, remote || {});
    return Object.keys(local || {}).length ? local : (remote || {});
  }
  function mergeArchives(...groups) {
    const seen = new Set(), out = [];
    for (const group of groups) for (const item of Array.isArray(group) ? group : []) {
      let key;
      try { key = JSON.stringify(item); } catch (_) { continue; }
      if (!seen.has(key)) { seen.add(key); out.push(item); }
    }
    return out.slice(-100);
  }

  class LearningStore {
    constructor(options) {
      this.getPublic = options.getPublic;
      this.setPublic = options.setPublic;
      this.onStatus = options.onStatus || function () {};
      this.loop = StudyLoop.importPublicV1(parseStorage(LOOP_KEY, null), this.getPublic());
      this.legacyProgress = parseStorage(LEGACY_KEY, {});
      this.loop = StudyLoop.importLegacy(this.loop, this.legacyProgress);
      this.legacyArchives = [];
      this.server = { available: false, status: isLocalHost() ? "正在连接本机磁盘" : "静态模式：仅本浏览器", lastSyncAt: "", pending: false };
      this.timer = 0; this.sequence = 0; this.syncing = false; this.dirty = false; this.syncPromise = null;
      this.status();
    }
    status(extra) {
      if (extra) Object.assign(this.server, extra);
      this.onStatus(Object.assign({}, this.server), this.loop);
    }
    snapshot() {
      return {
        schema: ENVELOPE_SCHEMA,
        exportedAt: new Date().toISOString(),
        loop: this.loop,
        legacyProgress: this.legacyProgress,
        legacyArchives: this.legacyArchives,
        publicProgress: this.getPublic()
      };
    }
    persist() {
      try { localStorage.setItem(LOOP_KEY, JSON.stringify(this.loop)); } catch (_) { this.status({ status: "浏览器存储失败；请立即导出备份" }); }
    }
    save(options) {
      this.loop = StudyLoop.touch(this.loop);
      this.persist(); this.dirty = true;
      if (!options || options.sync !== false) this.queueSync();
      this.status();
    }
    recordAttempt(attempt) {
      this.loop = StudyLoop.recordAttempt(this.loop, attempt);
      // recordAttempt 保留作答实际时间；另用当前时间标记本端变化，保证同步不会被旧事件时间压住。
      this.save(); return this.loop;
    }
    appendEvent(event) {
      StudyLoop.appendEvent(this.loop, event); this.save(); return this.loop;
    }
    startDiagnostic(courseId, entries, id) {
      const sessionId = id || `diagnostic:${courseId}:${Date.now()}`;
      if (!this.loop.diagnostics[sessionId]) {
        this.loop.diagnostics[sessionId] = {
          id: sessionId, courseId, startedAt: new Date().toISOString(), completedAt: "",
          itemIds: entries.map(entry => entry.question.id), itemKeys: entries.map(entry => entry.itemKey),
          note: "跨章小样本基线；不是全科掌握率或正式考试预测"
        };
        this.save();
      }
      return sessionId;
    }
    completeDiagnostic(sessionId) {
      const session = this.loop.diagnostics[sessionId]; if (!session) return;
      session.completedAt = new Date().toISOString(); this.save();
    }
    startMock(courseId, setMode, entries, durationMin, id) {
      const runId = id || `mock:${courseId}:${Date.now()}`;
      if (!this.loop.mockRuns[runId]) {
        this.loop.mockRuns[runId] = {
          id: runId, courseId, setMode, startedAt: new Date().toISOString(), submittedAt: "",
          durationMin, itemKeys: entries.map(entry => entry.itemKey)
        };
        this.save();
      }
      return runId;
    }
    completeMock(runId) {
      const run = this.loop.mockRuns[runId]; if (!run) return;
      run.submittedAt = new Date().toISOString(); this.save();
    }
    markTask(taskId, date) {
      const day = date || StudyLoop.localDate(new Date().toISOString());
      this.loop.tasksDone[`${day}:${taskId}`] = new Date().toISOString(); this.save();
    }
    updateSettings(settings) {
      this.loop.settings = Object.assign({}, this.loop.settings, settings, { updatedAt: new Date().toISOString() });
      this.save();
    }
    async init() {
      this.persist();
      if (!isLocalHost() || location.protocol === "file:" || navigator.onLine === false) {
        this.status({ status: navigator.onLine === false ? "离线模式：使用本浏览器记录与已缓存内容" : "静态模式：仅本浏览器；可手动导出" });
        return this;
      }
      try {
        const health = await fetch("./api/health", { cache: "no-store" }).then(response => response.ok ? response.json() : null);
        if (!health || health.service !== "local-learning-loop") throw new Error("not learning server");
        this.status({ available: true, status: "本机磁盘已连接，正在合并" });
        const remote = await fetch("./api/progress", { cache: "no-store" }).then(response => {
          if (!response.ok) throw new Error("progress read failed"); return response.json();
        });
        this.applyRemote(remote, true);
        await this.syncNow();
      } catch (_) {
        this.status({ available: false, status: "磁盘服务不可用：已保留浏览器记录，可导出" });
      }
      return this;
    }
    applyRemote(remote, includePublic) {
      if (!remote || typeof remote !== "object") return;
      const localPublic = this.getPublic();
      this.loop = StudyLoop.merge(this.loop, remote.loop);
      if (remote.legacyProgress && typeof remote.legacyProgress === "object") this.legacyProgress = mergeLegacy(this.legacyProgress, remote.legacyProgress);
      this.legacyArchives = mergeArchives(this.legacyArchives, remote.legacyArchives);
      if (includePublic && remote.publicProgress && typeof remote.publicProgress === "object") {
        this.setPublic(StudyLoop.mergePublicV1(localPublic, remote.publicProgress), { sync: false });
      }
      this.loop = StudyLoop.importLegacy(this.loop, this.legacyProgress);
      this.loop = StudyLoop.importPublicV1(this.loop, this.getPublic());
      this.persist();
      this.status({ available: true, pending: true, lastSyncAt: remote.updatedAt || new Date().toISOString(), status: "已读取并合并本机记录，等待回写" });
    }
    queueSync() {
      if (!this.server.available) return;
      clearTimeout(this.timer); this.status({ pending: true, status: "等待同步到本机磁盘" });
      this.timer = setTimeout(() => this.syncNow(), 450);
    }
    async syncOnce() {
      ++this.sequence; this.syncing = true; this.dirty = false;
      this.status({ pending: true, status: "正在合并到本机磁盘" });
      try {
        const response = await fetch("./api/progress", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(this.snapshot()), cache: "no-store"
        });
        if (!response.ok) throw new Error("sync failed");
        const remote = await response.json();
        // 响应生成后浏览器可能又写了新草稿：先保留本地，再由单flight循环接续回写。
        this.applyRemote(remote, false);
        this.syncing = false;
        this.status({
          pending: this.dirty, available: true,
          status: this.dirty ? "本机记录有新变化，继续同步" : "本机磁盘已同步",
          lastSyncAt: remote.updatedAt || new Date().toISOString()
        });
        return true;
      } catch (_) {
        this.syncing = false; this.dirty = true;
        this.status({ pending: false, available: false, status: "磁盘同步失败：浏览器记录仍在，请导出备份" });
        return false;
      }
    }
    async syncNow() {
      if (!this.server.available) return false;
      // 手动同步与自动同步共用同一Promise；并发调用不得提前报告失败或完成。
      this.dirty = true;
      if (this.syncPromise) return this.syncPromise;
      const operation = (async () => {
        let succeeded = false;
        while (this.dirty && this.server.available) succeeded = await this.syncOnce();
        return succeeded && this.server.available && !this.dirty;
      })();
      this.syncPromise = operation;
      try { return await operation; }
      finally { if (this.syncPromise === operation) this.syncPromise = null; }
    }
    export() {
      const date = StudyLoop.localDate(new Date().toISOString());
      download(`学习闭环备份_${date}.json`, JSON.stringify(this.snapshot(), null, 2));
    }
    async importFile(file) {
      if (!file || file.size > 12 * 1024 * 1024) throw new Error("备份为空或超过 12 MiB");
      const parsed = JSON.parse(await file.text());
      if (parsed.schema && parsed.schema !== ENVELOPE_SCHEMA) throw new Error("不是受支持的学习闭环备份");
      if (parsed.loop) this.loop = StudyLoop.merge(this.loop, parsed.loop);
      else if (parsed.version && (parsed.attempts || parsed.reviewCards)) this.loop = StudyLoop.merge(this.loop, parsed);
      else throw new Error("备份中没有可识别的学习事件");
      if (parsed.legacyProgress && typeof parsed.legacyProgress === "object") {
        const incoming = JSON.stringify(parsed.legacyProgress), current = JSON.stringify(this.legacyProgress);
        if (incoming !== current && Object.keys(this.legacyProgress).length) this.legacyArchives.push({ importedAt: new Date().toISOString(), data: this.legacyProgress });
        this.legacyProgress = mergeLegacy(this.legacyProgress, parsed.legacyProgress);
      }
      if (Array.isArray(parsed.legacyArchives)) this.legacyArchives = mergeArchives(this.legacyArchives, parsed.legacyArchives);
      this.loop = StudyLoop.importLegacy(this.loop, this.legacyProgress);
      if (parsed.publicProgress) {
        this.loop = StudyLoop.importPublicV1(this.loop, parsed.publicProgress);
        this.setPublic(StudyLoop.mergePublicV1(this.getPublic(), parsed.publicProgress), { sync: false });
      }
      this.save(); await this.syncNow(); return this.loop;
    }
  }

  global.StudyLoopStore = { LearningStore, LOOP_KEY, LEGACY_KEY, ENVELOPE_SCHEMA, download };
})(window);
