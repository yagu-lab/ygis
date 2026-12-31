/*
 * YGIS Service Worker：一度開けば、電波のない所でも起動できるようにする。
 *  画面を開くたびに、公開先の版の番号だけを確かめる。保存したものと同じなら、保存したものだけで開く（ほかの通信はしない）。版が上がっていれば、最新のファイルを取り寄せて開き、裏で、新しい版の分を保存する。
 *  保存場所の名前は js/version.js のバージョン番号で決まる。公開するときは、必ずそこを上げること（上げないと、利用者には、前のファイルのまま届かない）。
 *  サンプルデータ（sample フォルダ）は大きいので、版が変わっても取り直さない。中身を変えたら、SAMPLES の名前の番号を上げること。
 *  保存するファイルの一覧は js/files.js。
 */
importScripts('./js/version.js', './js/files.js');

const PREFIX = 'ygis-';        // 同じ公開先にあるほかのアプリの保存分は、触らない
const CACHE = PREFIX + self.YGIS_VERSION;
const TILES = 'ygis-tiles';     // 背景図のタイル（js/map/tile-store.js）。版が変わっても残す
const SAMPLES = 'ygis-samples-2';
const SAMPLE_FOLDER = new URL('./sample/', self.location.href).href;
const WAIT_MS = 2500;          // 版の番号が、これより長く届かなければ、つながりにくいとみなして、保存したもので開く
const IS_LOCAL = ['localhost', '127.0.0.1'].includes(self.location.hostname);      // 手元で確かめているとき（版の番号を上げずに直したファイルも、すぐ使う）
const FILES = [...self.YGIS_FILES.start, ...self.YGIS_FILES.others];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'no-cache' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((name) => name.startsWith(PREFIX) && ![CACHE, TILES, SAMPLES].includes(name)).map((name) => caches.delete(name))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;      // YGIS のフォルダの中だけを受け持つ（ほかのアプリやほかの配信元のものは、通すだけ）
  if (request.mode === 'navigate') {
    usesSaved = checkVersion();
    event.waitUntil(refill());
  }
  event.respondWith(request.url.startsWith(SAMPLE_FOLDER) ? sampleFor(request) : respond(request));
});

let usesSaved = Promise.resolve(!IS_LOCAL);        // 「保存したものを使ってよいか」の答え。画面を開くときにだけ確かめる（開いたままの間に新しい版が出ても、あとから読む部品だけが、新しい版のものになりにくいように）

/** 保存したものを使ってよいか：公開先の版が同じとき。答えが届かないとき（つながらない・電波が弱い）も、保存したもので開く */
async function checkVersion() {
  if (IS_LOCAL) return false;
  const late = new Promise((resolve) => { setTimeout(resolve, WAIT_MS); });
  const answer = await Promise.race([fetch('./js/version.js', { cache: 'no-cache' }).then((response) => response.text()).catch(() => null), late]);
  const version = answer?.match(/YGIS_VERSION = '(.+)'/)?.[1];
  return !version || version === self.YGIS_VERSION;
}

/** 保存したものが欠けていたら、入れ直す（同じ公開先のほかのアプリや、ブラウザの片付けで、消えることがあるため）。つながっていなければ、次に開いたときに試す */
async function refill() {
  if (!await usesSaved) return;                    // 新しい版のファイルが、混ざらないように
  const cache = await caches.open(CACHE), kept = new Set((await cache.keys()).map(({ url }) => url.split('?')[0])), lost = FILES.filter((file) => !kept.has(new URL(file, self.location.href).href));
  await Promise.all(lost.map((file) => cache.add(new Request(file, { cache: 'no-cache' })).catch(() => null)));
}

/** 最新のものを取り寄せる（届かなければ null） */
const fetchLatest = (request) => fetch(request, { cache: 'no-cache' }).then((response) => (response.ok ? response : null), () => null);

/** アプリのファイル。最新のものを取り寄せるときも、届かなければ、保存したものを使う */
async function respond(request) {
  const cache = await caches.open(CACHE), saved = await cache.match(request, { ignoreSearch: true });
  if (!saved) return fetch(request, { cache: 'no-cache' });
  const early = request.mode === 'navigate' ? fetchLatest(request) : null;      // 版が上がっていたときに、すぐ渡せるよう、版の番号と同時に頼んでおく
  return await usesSaved ? saved : await (early ?? fetchLatest(request)) ?? saved;
}

/** サンプルデータ：1度取り寄せたら、保存したものを使う（途中で中止されたり、空きがなかったりして保存できなくても、今回の表示には影響しない） */
async function sampleFor(request) {
  const cache = await caches.open(SAMPLES), saved = await cache.match(request);
  if (saved) return saved;
  const response = await fetch(request, { cache: 'no-cache' });
  if (response.ok) cache.put(request, response.clone()).catch(() => {});
  return response;
}
