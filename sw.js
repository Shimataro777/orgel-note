/* ============================================================
   オルゴールノート Service Worker
   電波がなくてもホーム画面から開けるように、アプリの本体を端末に置いておく。
   （My手帳 の sw.js と同じしくみ）

   ・曲や設定（localStorage）には触らない。扱うのは index.html・アイコンなど本体だけ
   ・版数は index.html の window.__ON_VERSION ひとつで決まる。
     index.html が "./sw.js?v=版数" で登録するので、ここに版数を書かないこと
   ・置いておくファイルは、index.html の中の src="./…" / href="./…" から拾う
   ・オフラインでも使えるもの：開く・打ち込む・再生・保存・動画と MP3 の書き出し・バックアップのファイル
     （Googleドライブの同期は、電波が戻ったときに自動で行う）
   ============================================================ */

const VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const APP_CACHE = "on-app-" + VERSION;
/* 文字（Google Fonts）は版をまたいで使い回す */
const FONT_CACHE = "on-fonts-v1";
/* MP3 を作る部品（lamejs）。版をまたいで使い回す。オフラインでも MP3 を作れるように、入れるときに取っておく */
const LIB_CACHE = "on-libs-v1";
const LIBS = ["https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js", "https://unpkg.com/lamejs@1.2.1/lame.min.js"];
/* index.html から拾えないもの（manifest の中のアイコン） */
const EXTRA_FILES = ["./icon-192.png", "./icon-512.png"];
/* 電波が弱いとき、この時間だけ待って端末の控えに切り替える */
const NETWORK_WAIT_MS = 3000;
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rj) => setTimeout(() => rj(new Error("timeout")), ms))]);

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    /* cache: "reload" ＝ ブラウザの一時置き場を通さず、かならず最新を取りに行く */
    const res = await withTimeout(fetch("./index.html", { cache: "reload" }), 20000);
    if (!res.ok) throw new Error("index.html を取れませんでした");
    const html = await res.clone().text();
    const files = new Set(EXTRA_FILES);
    for (const m of html.matchAll(/\b(?:src|href)="(\.\/[^"]+)"/g)) files.add(m[1]);
    /* 本体（index.html）は必ず。アイコンなどは取れたものだけ（1つ取れなくても、オフラインで開けるようにする） */
    await cache.put("./index.html", res);
    await Promise.all([...files].map((u) => withTimeout(cache.add(new Request(u, { cache: "reload" })), 10000).catch(() => {})));
    /* MP3 の部品：まだ持っていなければ、どちらか取れたほうを置いておく（取れなくても入れ替えは進める） */
    try {
      const lib = await caches.open(LIB_CACHE);
      if (!(await lib.match(LIBS[0])) && !(await lib.match(LIBS[1]))) {
        for (const u of LIBS) {
          try { const r = await withTimeout(fetch(u, { mode: "cors" }), 5000); if (r.ok) { await lib.put(u, r); break; } } catch (e) { /* 次へ（5秒で見切る：電波が弱くても入れ替えが止まらないように） */ }
        }
      }
    } catch (e) { /* noop */ }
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
  const url = new URL(req.url);
  /* 「最新版に更新」が版数を確かめる取りに行き（cache: "no-store"・?_=時刻）は、控えを使わずそのままサーバーへ。
     **ここを外さないこと。** 外すと控えの古い index.html が返り、いつまでも「最新です」になる。
     端末によっては cache の指定が見えないので、?_= でも見分ける（控えにためこまないため） */
  if (req.cache === "no-store" || url.searchParams.has("_")) return;
  if (url.origin === self.location.origin) {
    if (req.mode === "navigate") event.respondWith(openPage());
    else if (!url.pathname.endsWith("/sw.js")) event.respondWith(appFile(req));
    return;
  }
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") { event.respondWith(fontFile(req)); return; }
  if (LIBS.includes(url.href)) { event.respondWith(libFile(req)); return; }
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
  /* 電波が弱いとき、文字の読み込みを待って画面が出ないことがないよう、2.5秒で見切る（そのときは端末の文字で表示） */
  try {
    const res = await Promise.race([fetch(req), new Promise((_, rj) => setTimeout(() => rj(new Error("timeout")), 2500))]);
    if (res && (res.ok || res.type === "opaque")) cache.put(req, res.clone());
    return res;
  } catch (e) {
    return new Response("", { status: 200, headers: { "Content-Type": new URL(req.url).hostname === "fonts.googleapis.com" ? "text/css" : "font/woff2" } });
  }
}
/* MP3 の部品：端末にあればそれを（どちらの置き場所のものでも同じ中身） */
async function libFile(req) {
  const cache = await caches.open(LIB_CACHE);
  const hit = (await cache.match(req.url)) || (await cache.match(LIBS[0])) || (await cache.match(LIBS[1]));
  if (hit) return hit;
  const res = await fetch(req);
  if (res && (res.ok || res.type === "opaque")) cache.put(req.url, res.clone());
  return res;
}
