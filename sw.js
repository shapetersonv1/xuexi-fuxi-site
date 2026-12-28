/* 道生一 · 四考动态复习学习台 V7 · Service Worker（PWA 离线缓存）
 * 核心应用/课程包：严格预缓存，安装不完整则不替换旧版本。
 * 课件原图等重资源：stale-while-revalidate，访问后离线可用，不强制预下载 83MB。
 * /api/* 本地接口：直连网络，永不缓存。
 */
const CACHE_PREFIX = "daoshengyi-studio-";
const CACHE_NAME = "daoshengyi-studio-v7-8f97fefe43bb8c78";
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./dashboard.css",
  "./dashboard.js",
  "./progress.js",
  "./app.js",
  "./manifest.webmanifest",
  "./assets/favicon.svg",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./vendor/katex/katex.min.css",
  "./vendor/katex/katex.min.js",
  "./vendor/katex/auto-render.min.js",
  "./vendor/katex/fonts/KaTeX_Main-Regular.woff2",
  "./vendor/katex/fonts/KaTeX_Main-Bold.woff2",
  "./vendor/katex/fonts/KaTeX_Main-Italic.woff2",
  "./vendor/katex/fonts/KaTeX_Math-Italic.woff2",
  "./vendor/katex/fonts/KaTeX_Size1-Regular.woff2",
  "./vendor/katex/fonts/KaTeX_Size2-Regular.woff2",
  "./vendor/marked.min.js",
  "./vendor/mermaid.min.js",
  "./data/manifest.json",
  "./data/search_index.json",
  "./data/courses/ai_env_innovation.json",
  "./data/courses/maogai_2023.json",
  "./data/courses/eia.json",
  "./data/courses/water_pollution.json",
  "./data/courses/machine_learning.json",
  "./data/courses/instrumental_analysis.json",
  "./data/courses/situation_policy_e.json",
  "./assets/infographics/aienv_01_physics_redlines.webp",
  "./assets/infographics/aienv_02_cross_media.webp",
  "./assets/infographics/maogai_01_timeline.webp",
  "./assets/infographics/maogai_02_framework.webp",
  "./assets/infographics/eia_01_seven_hj.webp",
  "./assets/infographics/eia_02_risk_models.webp",
  "./assets/infographics/water_01_a2o.webp",
  "./assets/infographics/water_02_sp_process.webp",
  "./slides/maogai_2023/d01_p001.webp"
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // 不吞错：核心包缺任何一项都保持旧 SW/旧缓存，不制造“看似安装成功”的残缺离线版。
    await cache.addAll(CORE_ASSETS.map((url) => new Request(url, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    // Cache Storage 按 origin 共享：只能清理本应用旧版本，不能误删其他 Pages 项目。
    await Promise.all(keys
      .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

function isStaticHeavyAsset(pathname) {
  return pathname.includes("/vendor/") || pathname.includes("/assets/") || pathname.includes("/slides/") || pathname.includes("/sources/");
}

async function fetchAndCache(request, cacheName) {
  const response = await fetch(request);
  if (response && response.ok) {
    const cache = await caches.open(cacheName);
    await cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.includes("/api/")) return;

  const network = fetchAndCache(request, CACHE_NAME);
  if (isStaticHeavyAsset(url.pathname)) {
    // 真正的 stale-while-revalidate：命中立即返回，后台更新；失败不影响旧缓存。
    event.waitUntil(network.then(() => undefined).catch(() => undefined));
    event.respondWith(caches.match(request).then((cached) => cached || network));
    return;
  }

  // HTML/JS/CSS/JSON 网络优先，离线精确回退；缓存写入完成后再交付响应。
  event.respondWith(network.catch(() => caches.match(request)));
});
