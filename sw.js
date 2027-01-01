/* 学习台三内容板块与学习控制闭环：轻量核心包预缓存，重资源访问后缓存。 */
const CACHE_PREFIX = "daoshengyi-learning-";
const CACHE_NAME = "daoshengyi-learning-v1-67daa48deb80bd00";
const CORE_ASSETS = [
  "./", "./index.html", "./styles.css", "./learning.css", "./app.js",
  "./learning.js", "./progress.js", "./loop-store.js", "./loop-ui.js",
  "./manifest.webmanifest", "./data/learning/config.json",
  "./assets/favicon.svg", "./assets/icon-192.png", "./assets/icon-512.png",
  "./vendor/marked.min.js", "./vendor/katex/katex.min.css", "./vendor/katex/katex.min.js",
  "./vendor/katex/auto-render.min.js",
  "./vendor/katex/fonts/KaTeX_Main-Regular.woff2", "./vendor/katex/fonts/KaTeX_Main-Bold.woff2",
  "./vendor/katex/fonts/KaTeX_Main-Italic.woff2", "./vendor/katex/fonts/KaTeX_Math-Italic.woff2",
  "./vendor/katex/fonts/KaTeX_Size1-Regular.woff2", "./vendor/katex/fonts/KaTeX_Size2-Regular.woff2"
];

async function cacheJson(cache, url) {
  const request = new Request(url, { cache: "reload" });
  const response = await fetch(request);
  if (!response.ok) throw new Error(`离线核心资源缺失：${url} (${response.status})`);
  await cache.put(request, response.clone());
  return response.json();
}

async function cacheRequests(cache, urls, limit = 4) {
  const queue = [...new Set(urls)];
  let cursor = 0;
  async function worker() {
    while (cursor < queue.length) {
      const url = queue[cursor++];
      await cache.add(new Request(url, { cache: "reload" }));
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, () => worker()));
}

async function cacheCourseCore(cache, id) {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("离线课程标识无效");
  // 四科各由一个工作流处理，安装期动态请求最多约四条并发。
  await cacheJson(cache, `./data/learn/${id}.json`);
  const materials = await cacheJson(cache, `./data/materials/${id}/index.json`);
  const selftest = await cacheJson(cache, `./data/selftest/${id}/index.json`);
  const deferred = [];
  const firstMaterial = materials.chapters?.[0];
  if (firstMaterial?.url) {
    const chapter = await cacheJson(cache, firstMaterial.url);
    const image = chapter.docs?.[0]?.pages?.[0]?.img_url;
    if (typeof image === "string" && image.startsWith("./")) deferred.push(image);
  }
  for (const set of selftest.sets || []) {
    const first = set.chapters?.[0]?.url;
    if (first) deferred.push(first);
  }
  return deferred;
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cacheRequests(cache, CORE_ASSETS);
    const manifest = await cacheJson(cache, "./data/learn/manifest.json");
    const ids = Array.isArray(manifest.core_ids) ? manifest.core_ids : [];
    const nested = await Promise.all(ids.map((id) => cacheCourseCore(cache, id)));
    // 只预取各题集首个分片和每科首张页图；其余章、全文搜索、PDF均按需。
    await cacheRequests(cache, nested.flat());
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map((key) => caches.delete(key)));
    // 不删除旧应用 daoshengyi-studio-* 之外的其他站点缓存；旧学习台缓存只在本应用新缓存就绪后清理。
    await Promise.all(keys.filter((key) => key.startsWith("daoshengyi-studio-")).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

function isStaticHeavyAsset(pathname) {
  return pathname.includes("/vendor/") || pathname.includes("/assets/") || pathname.includes("/slides/") || pathname.includes("/sources/") || pathname.includes("/media/");
}

async function cachedRangeResponse(request, cached) {
  const range = request.headers.get("range");
  if (!cached || !range || cached.status !== 200 || !new URL(request.url).pathname.includes("/media/")) return cached;
  const match = /^bytes=(\d+)-(\d*)$/.exec(range);
  if (!match) return cached;
  const buffer = await cached.arrayBuffer();
  const start = Number(match[1]);
  const requestedEnd = match[2] ? Number(match[2]) : buffer.byteLength - 1;
  const end = Math.min(requestedEnd, buffer.byteLength - 1);
  if (start > end || start >= buffer.byteLength) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${buffer.byteLength}` } });
  }
  const headers = new Headers(cached.headers);
  headers.set("Content-Range", `bytes ${start}-${end}/${buffer.byteLength}`);
  headers.set("Content-Length", String(end - start + 1));
  headers.set("Accept-Ranges", "bytes");
  return new Response(buffer.slice(start, end + 1), { status: 206, statusText: "Partial Content", headers });
}

async function fetchAndCache(request) {
  const response = await fetch(request);
  if (response.status === 200) {
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, response.clone());
    } catch (_) {
      // 配额不足不妨碍联网学习；安装阶段的预缓存仍会严格失败。
    }
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.includes("/api/")) return;
  if (isStaticHeavyAsset(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      // 不可变重资源命中后不再同时发起网络请求；未命中才联网并写回当前缓存。
      if (cached) return cachedRangeResponse(request, cached);
      return fetchAndCache(request);
    })());
    return;
  }
  event.respondWith(fetchAndCache(request).catch(async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    if (cached) return cached;
    if (request.mode === "navigate") return cache.match("./index.html");
    return Response.error();
  }));
});
