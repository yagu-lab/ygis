/*
 * YGIS Service Worker：一度開けば、すぐに、電波のない所でも起動できるようにする。
 *  画面は、端末に保存したファイルだけで開く（公開先の返事は待たない）。新しい版が公開されていれば、ブラウザが裏でこのファイルを取り直し、新しい版の分をひとそろい保存する。
 *  どの版で開くかは、ひとそろいの保存分のうち、いちばん前の版。前の版の分は、YGIS の画面が1つも開いていないときに開くか、再読み込みしたとき（js/boot.js）に消すので、そこで新しい版に切り替わる。
 *  開いている画面の途中で、版が変わることはない。だから、新旧のファイルは混ざらない。
 *  保存場所の名前は js/version.js のバージョン番号で決まる。公開するときは、必ずそこを上げること（上げないと、利用者には、前のファイルのまま届かない）。
 *  サンプルデータ（sample フォルダ）は大きいので、版が変わっても取り直さない。中身を変えたら、SAMPLES の名前の番号を上げること。
 *  保存するファイルの一覧は js/files.js。
 */
importScripts('./js/version.js', './js/files.js');

const CACHE = `ygis-${self.YGIS_VERSION}`;
const APP_CACHE = /^ygis-\d/, SAMPLE_CACHE = /^ygis-samples-/;      // 消してよい保存分。このほか（背景図のタイル ygis-tiles・同じ公開先にあるほかのアプリのもの）は、触らない
const SAMPLES = 'ygis-samples-2';
const SAMPLE_FOLDER = new URL('./sample/', self.location.href).href;
const IS_LOCAL = ['localhost', '127.0.0.1'].includes(self.location.hostname);      // 手元で確かめているとき（版の番号を上げずに直したファイルも、すぐ使う）
const FILES = [...self.YGIS_FILES.start, ...self.YGIS_FILES.others];
const WHOLE = './whole';        // 同じ版のファイルがひとそろいになった印（保存した中に、この名前で入れる）
const byVersion = new Intl.Collator('en', { numeric: true }).compare;      // 保存分の名前を、版の番号の順に比べる

self.addEventListener('install', (event) => {
  event.waitUntil(fill().then(() => {
    const { active } = self.registration;
    if (active && !active.scriptURL.endsWith(self.location.search)) self.skipWaiting();      // 登録の名前（js/main.js）が違う、前の sw.js からは、すぐに代わる。新しい名前で登録するのは新しい版の画面だけなので、開いている画面は、もう新しい版になっている
  }));
});

self.addEventListener('activate', (event) => {
  source = chooseCache();
  event.waitUntil(self.clients.claim()
    .then(() => caches.keys())
    .then((names) => Promise.all(names.filter((name) => SAMPLE_CACHE.test(name) && name !== SAMPLES).map((name) => caches.delete(name)))));
});

/* 開き始めた画面（js/boot.js）から、自分の版の番号が届く。もっと新しい版がそろっていて、ほかに YGIS の画面がなければ、前の版の分を消して、開き直してもらう（true を返す） */
self.addEventListener('message', (event) => {
  event.waitUntil((async () => {
    const newest = (await findWhole()).at(-1), isReady = Boolean(newest) && byVersion(newest, `ygis-${event.data}`) > 0 && await countWindows() === 1;
    if (isReady) await moveOn();
    event.ports[0].postMessage(isReady);
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;      // YGIS のフォルダの中だけを受け持つ（ほかのアプリやほかの配信元のものは、通すだけ）
  if (request.cache === 'reload' && !request.destination) return;                                // js/boot.js が、公開先から取り直しているとき
  if (request.mode === 'navigate') {
    source = countWindows().then((count) => (count ? null : moveOn())).then(chooseCache);
    event.waitUntil(source.then((name) => name ?? fill()).catch((error) => console.warn('オフライン用のファイルを、そろえられませんでした', error)));
  }
  event.respondWith(request.url.startsWith(SAMPLE_FOLDER) ? sampleFor(request) : respond(request));
});

/** 開いている YGIS の画面の数（開き始めたばかりの画面は、まだ数に入らない。再読み込みのときは、前の画面が数に入る） */
const countWindows = async () => (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).length;

/** アプリのファイルの保存分の名前を、版の番号の順に */
const findCaches = async () => (await caches.keys()).filter((name) => APP_CACHE.test(name)).sort(byVersion);

/** そのうち、ひとそろいのもの */
async function findWhole() {
  const names = await findCaches(), marks = await Promise.all(names.map((name) => caches.match(WHOLE, { cacheName: name })));
  return names.filter((name, i) => marks[i]);
}

/** ひとそろいのもののうち、いちばん新しい版に移る：それより前の版の分を消す */
async function moveOn() {
  const names = await findCaches(), newest = (await findWhole()).at(-1);
  await Promise.all(names.slice(0, Math.max(names.indexOf(newest), 0)).map((name) => caches.delete(name)));
}

/** どの保存分のファイルを渡すか：ひとそろいのもののうち、いちばん前の版。なければ null（全部を公開先から取り寄せる） */
async function chooseCache() {
  const [name = null] = await findWhole();
  return name === CACHE && (await findLost()).length ? null : name;
}

/** 自分の版の保存分に、足りないもの（取り寄せている途中で閉じたとき。同じ公開先のほかのアプリや、ブラウザの片付けで、消えることもある） */
async function findLost() {
  const kept = new Set((await (await caches.open(CACHE)).keys()).map(({ url }) => url));
  return [...FILES, WHOLE].filter((file) => !kept.has(new URL(file, self.location.href).href));
}

/** 足りないファイルを取り寄せて、保存する（途中で閉じても、次は、残りの分から続ける）。取り寄せ終わったときに次の版が公開されていたら、新旧が混ざっているかもしれないので、捨てる */
async function fill() {
  const cache = await caches.open(CACHE), lost = await findLost();
  if (!lost.length) return;
  await cache.delete(WHOLE);
  await Promise.all(lost.filter((file) => file !== WHOLE).map(async (file) => cache.put(file, await fetchLatest(file))));
  const version = await (await fetchLatest('./js/version.js')).text();
  if (!version.includes(`'${self.YGIS_VERSION}'`)) {
    await caches.delete(CACHE);
    throw new Error('取り寄せている間に、次の版が公開されました');
  }
  await cache.put(WHOLE, new Response());
}

/** 公開先の最新のファイル。ブラウザには控えさせない（再読み込みで版が替わったときに、前の版の控えが混ざらないように） */
async function fetchLatest(file) {
  const response = await fetch(file, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`${response.url}（${response.status}）`);
  return new Response(response.body, { headers: { 'Content-Type': response.headers.get('Content-Type'), 'Cache-Control': 'no-cache' } });
}

/** アプリのファイル。保存したものがそろっていれば、それだけを使う。そろっていなければ、公開先から取り寄せる（届かなければ、保存したもの） */
async function respond(request) {
  const { saved, isWhole } = await findSaved(request).catch(() => ({}));
  return saved && isWhole && !IS_LOCAL ? saved : fetchLatest(request).catch(() => saved ?? fetch(request));
}

/** 保存したもの → { saved, isWhole（ひとそろいの中のものか） } */
async function findSaved(request) {
  const name = await source;
  return { saved: await caches.match(request, { cacheName: name ?? CACHE, ignoreSearch: true }), isWhole: Boolean(name) };
}

/** サンプルデータ：1度取り寄せたら、保存したものを使う（途中で中止されたり、空きがなかったりして保存できなくても、今回の表示には影響しない） */
async function sampleFor(request) {
  const cache = await caches.open(SAMPLES), saved = await cache.match(request);
  if (saved) return saved;
  const response = await fetch(request, { cache: 'no-cache' });
  if (response.ok) cache.put(request, response.clone()).catch(() => {});
  return response;
}

/*
 * どの保存分のファイルを渡すか。画面を開くたびに選び直す。
 *  ブラウザは、30 秒ほど用事がないと sw.js を休ませ、次に用事ができたときに、上から読み直す。画面を開いたまま、あとから読むファイル（計算の裏方など）は、ここで選んだものから渡す。
 *  上の道具（findCaches など）を使うので、必ず、いちばん下に置く。
 */
let source = chooseCache();
