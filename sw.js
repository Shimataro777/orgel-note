/* ============================================================
   オルゴールノート Service Worker
   電波がなくてもホーム画面から開けるように、アプリの本体を端末に置いておく。
   （My手帳 の sw.js と同じしくみ）

   ・曲や設定（localStorage）には触らない。扱うのは index.html・アイコンなど本体だけ
   ・版数は index.html の window.__ON_VERSION ひとつで決まる。
     index.html が "./sw.js?v=版数" で登録するので、ここに版数を書かないこと
   ・置いておくファイルは、index.html の中の src="./…" / href="./…" から拾う
   ============================================================ */

const VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const APP_CACHE = "on-app-" + VERSION;
/* 文字（Google Fonts）は版をまたいで使い回す */
const FONT_CACHE = "on-fonts-v1";
/* index.html から拾えないもの（manifest の中のアイコン） */
const EXTRA_FILES = ["./icon-192.png", "./icon-512.png"];
/* 電波が弱いとき、この時間だけ待って端末の控えに切り替える */
const NETWORK_WAIT_MS = 3000;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    /* cache: "reload" ＝ ブラウザの一時置き場を通さず、かならず最新を取りに行く */
    const res = await fetch("./index.html", { cache: "reload" });
    if (!res.ok) throw new Error("index.html を取れませんでした");
    const html = await res.clone().text();
    const files = new Set(EXTRA_FILES);
    for (const m of html.matchAll(/\b(?:src|href)="(\.\/[^"]+)"/g)) files.add(m[1]);
    /* 全部そろわなければ入れ替えない。そのときは前の版の控えがそのまま使われる */
    await cache.addAll([...files].map((u) => new Request(u, { cache: "reload" })));
    await cache.put("./index.html", res);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith("on-app-") && n !== APP_CACHE).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  /* 「最新版に更新」が版数を確かめる取りに行き（cache: "no-store"）は、控えを使わずそのままサーバーへ。
     **ここを外さないこと。** 外すと控えの古い index.html が返り、いつまでも「最新です」になる */
  if (req.cache === "no-store") return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    if (req.mode === "navigate") event.respondWith(openPage());
    else if (!url.pathname.endsWith("/sw.js")) event.respondWith(appFile(req));
    return;
  }
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") event.respondWith(fontFile(req));
  /* それ以外（Googleのログイン・ドライブなど）は、ふつうに取りに行く */
});

/* 画面そのもの：まず最新を取りに行き、だめなら（または遅ければ）端末の控え */
async function openPage() {
  const cached = () => caches.match("./index.html", { cacheName: APP_CACHE }).then((r) => r || caches.match("./index.html"));
  try {
    const res = await Promise.race([
      fetch("./index.html", { cache: "no-cache" }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), NETWORK_WAIT_MS)),
    ]);
    if (res && res.ok) return res;
    return (await cached()) || res;
  } catch (err) {
    const c = await cached();
    if (c) return c;
    throw err;
  }
}
/* アイコンなど：端末の控えを先に使う */
async function appFile(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res && res.ok) { const cache = await caches.open(APP_CACHE); cache.put(req, res.clone()); }
  return res;
}
/* 文字：一度取ったものは端末から */
async function fontFile(req) {
  const cache = await caches.open(FONT_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res && (res.ok || res.type === "opaque")) cache.put(req, res.clone());
  return res;
}
