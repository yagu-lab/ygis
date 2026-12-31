/*
 * YGIS Service Worker：一度開けば、電波のない所でも起動できるようにする。
 *  画面を開いたときは、最新のファイルを使い、できないとき（または WAIT_MS 待っても届かないとき）は保存したものを使う。1度確かめたファイルは、次に画面を開くまで、保存したものをすぐに渡す。
 *  保存場所の名前は js/version.js のバージョン番号で決まる。公開するときは、そこを上げるだけでよい。
 *  サンプルデータ（sample フォルダ）は大きいので、版が変わっても取り直さない。中身を変えたら、SAMPLES の名前の番号を上げること。
 *  ファイルを増やしたら、下の FILES にも加えること。
 */
importScripts('./js/version.js');

const PREFIX = 'ygis-';        // 同じ公開先にあるほかのアプリの保存分は、触らない
const CACHE = PREFIX + self.YGIS_VERSION;
const TILES = 'ygis-tiles';     // 背景図のタイル（js/map/tile-store.js）。版が変わっても残す
const SAMPLES = 'ygis-samples-1';
const SAMPLE_FOLDER = new URL('./sample/', self.location.href).href;
const WAIT_MS = 4000;
const QUIET_MS = 60000;        // つながりにくいと分かってから、これだけの間は、待たずに保存したものを使う
const FILES = [
  './', './index.html', './manifest.json', './manifest-mac.json',
  './css/base.css', './css/docks.css', './css/layout.css', './css/panels.css', './css/sheet.css', './css/splash.css',
  './js/version.js', './js/splash.js', './js/main.js',
  './js/app/choices.js', './js/app/commands-edit.js', './js/app/commands-hydrology.js', './js/app/commands-layer.js', './js/app/commands-layout.js',
  './js/app/commands-project.js', './js/app/companions.js', './js/app/digitizing.js', './js/app/editor.js', './js/app/export-geopdf.js',
  './js/app/export-layout.js', './js/app/export-raster.js', './js/app/feature-clipboard.js', './js/app/flow-range.js', './js/app/hydrology.js',
  './js/app/layer-crs.js', './js/app/load-news.js', './js/app/loader.js', './js/app/map-tools.js', './js/app/menus.js', './js/app/open-samples.js',
  './js/app/raster-kind.js', './js/app/run-export.js', './js/app/run-tool.js', './js/app/save-layer.js', './js/app/session.js',
  './js/app/stream-preview.js', './js/app/style-files.js', './js/app/water-flow.js',
  './js/core/background.js', './js/core/commands.js', './js/core/connections.js', './js/core/crs.js', './js/core/emitter.js', './js/core/format.js',
  './js/core/geometry.js', './js/core/pack.js', './js/core/problem.js', './js/core/project.js', './js/core/samples.js', './js/core/selection.js',
  './js/core/settings.js', './js/core/surface.js', './js/core/topology.js', './js/core/turns.js', './js/core/usage.js',
  './js/analysis/cells-in.js', './js/analysis/contour-worker.js', './js/analysis/ellipsoid-worker.js', './js/analysis/evaluate.js',
  './js/analysis/expression.js', './js/analysis/fill-gaps.js', './js/analysis/flow-worker.js', './js/analysis/forest.js',
  './js/analysis/forest-worker.js', './js/analysis/horn.js', './js/analysis/measure.js', './js/analysis/mosaic.js', './js/analysis/overlay-worker.js',
  './js/analysis/overlay.js', './js/analysis/profile.js', './js/analysis/raster-formula.js', './js/analysis/raster-maker.js',
  './js/analysis/relations.js', './js/analysis/resample.js', './js/analysis/watershed.js',
  './js/processing/areas.js', './js/processing/buffer.js', './js/processing/calculate.js', './js/processing/clip.js', './js/processing/contour.js',
  './js/processing/flight-kml.js', './js/processing/hydrology.js', './js/processing/index.js', './js/processing/join-place.js',
  './js/processing/join-table.js', './js/processing/mask.js', './js/processing/merge-layers.js', './js/processing/overlap.js',
  './js/processing/overlay-job.js', './js/processing/raster-job.js', './js/processing/raster-mosaic.js', './js/processing/relief.js',
  './js/processing/terrain-dsm.js', './js/processing/vectors.js', './js/processing/warp-raster.js', './js/processing/warp-vector.js',
  './js/io/columns.js', './js/io/csv.js', './js/io/dbf.js', './js/io/dem-format.js', './js/io/export-layer.js', './js/io/folders.js',
  './js/io/geojson.js', './js/io/geopdf.js', './js/io/geotiff-writer.js', './js/io/handle-store.js', './js/io/kml.js', './js/io/kml-writer.js',
  './js/io/open-files.js', './js/io/pdf.js', './js/io/project-file.js', './js/io/qml.js', './js/io/raster-source.js', './js/io/raster-worker.js',
  './js/io/read-photo.js', './js/io/save-file.js', './js/io/shapefile.js', './js/io/sheet-pdf.js', './js/io/style-file.js', './js/io/table-file.js',
  './js/io/text.js', './js/io/yaml.js', './js/io/zip.js',
  './js/layers/categories.js', './js/layers/dem-layer.js', './js/layers/feature-set.js', './js/layers/flow-layer.js', './js/layers/layer-node.js',
  './js/layers/missing-layer.js', './js/layers/photo-layer.js', './js/layers/raster-file.js', './js/layers/tile-layer.js',
  './js/layers/vector-layer.js',
  './js/map/camera-rig.js', './js/map/canopy-terrain.js', './js/map/color-ramps.js', './js/map/dem-terrain.js', './js/map/find-features.js',
  './js/map/flow-painter.js', './js/map/image-painter.js', './js/map/labels.js', './js/map/map-view.js', './js/map/mark-styles.js',
  './js/map/navigation.js', './js/map/paper.js', './js/map/photo-painter.js', './js/map/raster-terrain.js', './js/map/shaders.js',
  './js/map/tile-grid.js', './js/map/tile-painter.js', './js/map/tile-store.js', './js/map/vector-painter.js', './js/map/view-history.js',
  './js/sheet/book.js', './js/sheet/draw.js', './js/sheet/legend.js', './js/sheet/sheet.js', './js/sheet/svg.js',
  './js/tools/basin-tool.js', './js/tools/range-tool.js', './js/tools/ring-tool.js', './js/tools/rubber-band.js', './js/tools/select-tool.js',
  './js/tools/sketch-tool.js', './js/tools/tools.js', './js/tools/transform-tool.js', './js/tools/vertex-tool.js',
  './js/ui/attribute-table.js', './js/ui/browser-panel.js', './js/ui/bubble.js', './js/ui/card-places.js', './js/ui/category-list.js', './js/ui/class-form.js',
  './js/ui/clipboard.js', './js/ui/color-field.js', './js/ui/dialog.js', './js/ui/dialogs.js', './js/ui/docks.js', './js/ui/dom.js',
  './js/ui/drag-source.js', './js/ui/edit-dialogs.js', './js/ui/export-dialog.js', './js/ui/expression-parts.js', './js/ui/field-input.js',
  './js/ui/file-picker.js', './js/ui/flow-form.js', './js/ui/form-parts.js', './js/ui/help.js', './js/ui/hold.js', './js/ui/hydrology-panel.js',
  './js/ui/icons.js', './js/ui/info.js', './js/ui/layer-info.js', './js/ui/layer-panel.js', './js/ui/layer-properties.js', './js/ui/layout-form.js',
  './js/ui/layout-view.js', './js/ui/legend.js', './js/ui/map-cards.js', './js/ui/map-overlay.js', './js/ui/measure-rows.js', './js/ui/menu.js', './js/ui/messages.js',
  './js/ui/parts-panel.js', './js/ui/place-search.js', './js/ui/place-tabs.js', './js/ui/profile-panel.js', './js/ui/property-panel.js',
  './js/ui/raster-fields.js', './js/ui/raster-form.js', './js/ui/results.js', './js/ui/sample-dialog.js', './js/ui/save-place.js',
  './js/ui/scale-field.js', './js/ui/search-window.js', './js/ui/sort-list.js', './js/ui/splitter.js', './js/ui/status-bar.js',
  './js/ui/style-form.js', './js/ui/table-dialog.js', './js/ui/tool-dialog.js', './js/ui/tool-fields.js', './js/ui/toolbar.js',
  './js/ui/toolbox-panel.js', './js/ui/tree.js', './js/ui/value-search.js', './js/ui/vector-fields.js', './js/ui/window-frame.js',
  './lib/clipper2.js', './lib/geotiff.js', './lib/proj4.js', './lib/three.min.js',
  './icons/apple-touch-icon.png', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-mac-512.png', './icons/icon-maskable-512.png', './icons/icon.svg', './icons/logo.svg',
  './assets/splash.jpg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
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
    checked.clear();
    quietUntil = 0;
    event.waitUntil(refill());
  }
  event.respondWith(request.url.startsWith(SAMPLE_FOLDER) ? sampleFor(request) : respond(request));
});

/** 保存したものが欠けていたら、入れ直す（同じ公開先のほかのアプリや、ブラウザの片付けで、消えることがあるため）。つながっていなければ、次に開いたときに試す */
async function refill() {
  const cache = await caches.open(CACHE), kept = new Set((await cache.keys()).map(({ url }) => url.split('?')[0])), lost = FILES.filter((file) => !kept.has(new URL(file, self.location.href).href));
  await Promise.all(lost.map((file) => cache.add(new Request(file, { cache: 'no-cache' })).catch(() => null)));
}

/** 次からのために、保存しておく（途中で中止されたり、空きがなかったりして保存できなくても、今回の表示には影響しない） */
const keep = (cache, request, response) => cache.put(request, response.clone()).catch(() => {});

const checked = new Set();      // 画面を開いてから、最新だと確かめたファイル（計算の裏方が、始まるたびに同じファイルを確かめ直さないように）
let quietUntil = 0;             // この時刻までは、つながりにくいとみなす

async function respond(request) {
  const cache = await caches.open(CACHE), saved = await cache.match(request, { ignoreSearch: true });
  if (saved && (checked.has(request.url) || Date.now() < quietUntil)) return saved;
  const network = fetch(request, { cache: 'no-cache' }).then((response) => {
    if (response.ok) {
      keep(cache, request, response);
      checked.add(request.url);
    }
    return response;
  });
  if (!saved) return network;
  return new Promise((resolve) => {
    const useSaved = () => { quietUntil = Date.now() + QUIET_MS; resolve(saved); }, timer = setTimeout(useSaved, WAIT_MS);
    network.then((response) => resolve(response.ok ? response : saved), useSaved).finally(() => clearTimeout(timer));
  });
}

/** サンプルデータ：1度取り寄せたら、保存したものを使う */
async function sampleFor(request) {
  const cache = await caches.open(SAMPLES), saved = await cache.match(request);
  if (saved) return saved;
  const response = await fetch(request, { cache: 'no-cache' });
  if (response.ok) keep(cache, request, response);
  return response;
}
