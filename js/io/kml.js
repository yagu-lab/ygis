/**
 * KML・KMZ（Google Earth などの地図データ）を読む。点・線・面と、名称・説明・追加の属性（ExtendedData）を取り出す。
 *  色やアイコン、画像の重ね合わせは読まない。インターネット上のデータへのリンク（NetworkLink）は、たどらない。
 */
import { mapPoints } from '../core/geometry.js';
import { Problem } from '../core/problem.js';
import { breather } from '../core/turns.js';
import { Column, uniqueNames } from './columns.js';
import { isUtf8 } from './text.js';
import { unzip } from './zip.js';

const DEEPEST = 8;                     // KMZ の中のファイルどうしのリンクをたどる深さ
const OVERLAYS = ['GroundOverlay', 'ScreenOverlay', 'PhotoOverlay'];
const PREFIXES = { gx: 'http://www.google.com/kml/ext/2.2', kml: 'http://www.opengis.net/kml/2.2', atom: 'http://www.w3.org/2005/Atom', xsi: 'http://www.w3.org/2001/XMLSchema-instance' };
const TEXTS = ['name', 'description', 'folder'];      // 数だけが入っていても、文字として扱う属性
const JOINT = ' / ';                   // 入れ子のフォルダの名前のつなぎ

// ---- XML ----

/** 文字コードは、BOM・XML の1行目の指定・中身の順に決める */
function decodeXml(bytes) {
  const isUtf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff);
  if (isUtf16) return new TextDecoder(bytes[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(bytes);
  if (isUtf8(bytes)) return new TextDecoder().decode(bytes);
  const named = new TextDecoder('latin1').decode(bytes.subarray(0, 200)).match(/<\?xml[^>]*encoding=["']([\w-]+)["']/)?.[1] ?? '';
  return new TextDecoder(/euc-jp/i.test(named) ? 'euc-jp' : 'shift_jis').decode(bytes);
}

const parse = (text) => new DOMParser().parseFromString(text, 'application/xml');
const isBroken = (xml) => !!xml.querySelector('parsererror');

/** よくある書き間違い（宣言のない接頭辞・そのままの「&」・HTML だけの記号）を直す */
function mend(text) {
  const missing = [...new Set([...text.matchAll(/<\/?([A-Za-z][\w-]*):/g)].map(([, prefix]) => prefix))].filter((prefix) => !new RegExp(`xmlns:${prefix}\\s*=`).test(text));
  const declared = missing.map((prefix) => ` xmlns:${prefix}="${PREFIXES[prefix] ?? `urn:${prefix}`}"`).join('');
  return text.replace(/&nbsp;/g, '&#160;').replace(/&(?!(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/gi, '&amp;').replace(/<(?![?!])[^\s/>]+/, (root) => root + declared);
}

/** KML の文字 → { xml, isPartial（壊れていて、途中までしか読めないか） } */
function parseKml(bytes) {
  const text = decodeXml(bytes).trimStart();
  let xml = parse(text);
  if (isBroken(xml)) xml = parse(mend(text));
  const isPartial = isBroken(xml);
  if (!xml.getElementsByTagNameNS('*', 'Placemark').length && (isPartial || !/^kml$/i.test(xml.documentElement.localName))) throw new Problem('KML として読み取れません。壊れている可能性があります。');
  return { xml, isPartial };
}

const childrenOf = (node, name) => [...node?.children ?? []].filter((child) => child.localName === name);
const textOf = (node, name) => childrenOf(node, name)[0]?.textContent.trim() ?? '';

/** 説明などの HTML → 文字だけ（改行は残す） */
function plainText(html) {
  if (!/[<&]/.test(html)) return html;
  const { body } = new DOMParser().parseFromString(html, 'text/html');          // 画像を取り寄せたり、中の命令を動かしたりしない読み方
  body.querySelectorAll('script, style').forEach((node) => node.remove());
  body.querySelectorAll('br, p, div, li, table, tr, h1, h2, h3, h4').forEach((node) => { node.before('\n'); node.after('\n'); });
  body.querySelectorAll('td, th').forEach((node) => node.append(' '));
  return body.textContent.replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, '\n').trim();
}

// ---- 図形 ----

/** 「経度,緯度,高さ 経度,緯度,高さ …」→ [[経度, 緯度, 高さ]…]（読み取れなければ null） */
function pointsIn(text) {
  const points = text.trim().replace(/\s*,\s*/g, ',').split(/\s+/).filter(Boolean).map((item) => item.split(',').map((value) => (value ? Number(value) : NaN)));
  return points.length && points.every(isPlace) ? points : null;
}
const isPlace = ([lon, lat]) => Math.abs(lon) <= 180 && Math.abs(lat) <= 90;
const coordinatesOf = (node) => pointsIn(textOf(node, 'coordinates'));

/** 図形の要素 → [種類, 図形の部分] の一覧。読み取れないものは、部分を null にする */
const SHAPES = {
  Point: (node) => { const points = coordinatesOf(node); return [['point', points?.[0] ?? null]]; },
  LineString: (node) => [['line', lineFrom(coordinatesOf(node))]],
  LinearRing: (node) => [['line', lineFrom(coordinatesOf(node))]],
  Polygon: (node) => {
    const rings = ['outerBoundaryIs', 'innerBoundaryIs'].map((side) => childrenOf(node, side).flatMap((edge) => childrenOf(edge, 'LinearRing')).map((ring) => ringFrom(coordinatesOf(ring))));
    const [[outer], holes] = rings;
    return [['polygon', outer ? [outer, ...holes.filter(Boolean)] : null]];
  },
  Track: (node) => [['line', lineFrom(pointsIn(childrenOf(node, 'coord').map(({ textContent }) => textContent.trim().split(/\s+/).join(',')).join(' ')))]],
  MultiGeometry: (node) => [...node.children].flatMap(shapesOf),
  MultiTrack: (node) => [...node.children].flatMap(shapesOf),
};
const shapesOf = (node) => (Object.hasOwn(SHAPES, node.localName) ? SHAPES[node.localName](node) : []);
const lineFrom = (points) => (points?.length > 1 ? points : null);
const isSame = (a, b) => a[0] === b[0] && a[1] === b[1];
function ringFrom(points) {
  if (!points) return null;
  const ring = isSame(points[0], points.at(-1)) ? points : [...points, points[0]];
  return ring.length > 3 ? ring : null;
}

/** 図形の部分の、すべての点 */
const cornersOf = (geometry, part) => (geometry === 'point' ? [part] : geometry === 'line' ? part : part.flat());

// ---- 属性 ----

/** 1つの Placemark の属性 → [[名前, 値の文字]…] */
function attributesOf(placemark, path) {
  const rows = [['name', textOf(placemark, 'name')], ['description', plainText(textOf(placemark, 'description'))]];
  if (path) rows.push(['folder', path]);
  for (const box of childrenOf(placemark, 'ExtendedData')) {
    for (const item of box.children) {
      if (item.localName === 'Data') rows.push([item.getAttribute('name') ?? '', plainText(textOf(item, 'value'))]);
      else if (item.localName === 'SchemaData') rows.push(...childrenOf(item, 'SimpleData').map((each) => [each.getAttribute('name') ?? '', plainText(each.textContent.trim())]));
      else if (!item.children.length) rows.push([item.localName, plainText(item.textContent.trim())]);
    }
  }
  const [stamp] = childrenOf(placemark, 'TimeStamp'), [span] = childrenOf(placemark, 'TimeSpan'), times = [...placemark.getElementsByTagNameNS('*', 'when')].filter((when) => when.parentNode !== stamp);
  if (stamp) rows.push(['timestamp', textOf(stamp, 'when')]);
  const [begin, end] = span ? [textOf(span, 'begin'), textOf(span, 'end')] : [times[0], times.at(-1)].map((when) => when?.textContent.trim() ?? '');
  if (begin || end) rows.push(['begin', begin], ['end', end]);
  return rows;
}

/** 種類（点・線・面）ごとに、地物を集める */
class Sets {
  #sets = new Map();

  /** parts：図形の部分（点・線・面）の一覧、attributes：attributesOf の結果 */
  add(geometry, parts, attributes) {
    if (!this.#sets.has(geometry)) this.#sets.set(geometry, { keys: new Map(), rows: [], isTall: false });
    const set = this.#sets.get(geometry), cells = new Map(), seen = new Map();
    for (const [name, value] of attributes) {
      const turn = (seen.get(name) ?? 0) + 1, key = JSON.stringify([name, turn]);         // 1つの地物に同じ名前の属性が2つあれば、別の列にする
      seen.set(name, turn);
      if (!set.keys.has(key)) set.keys.set(key, name);
      cells.set(key, value);
    }
    set.isTall ||= parts.some((part) => cornersOf(geometry, part).some(([, , z]) => z));
    set.rows.push({ parts, cells });
  }

  /** → [{ geometry, fields, features, extra, height（点の高さを入れたフィールドの名前。高さがなければ空） }] */
  finish() {
    return [...this.#sets].map(([geometry, { keys, rows, isTall }]) => {
      const isHigh = isTall && geometry === 'point', order = [...keys.keys()], names = uniqueNames([...keys.values(), ...(isHigh ? ['altitude'] : [])]);
      const columns = names.map((name) => new Column(name, TEXTS.includes(name)));
      const cellsOf = ({ parts, cells }) => [...order.map((key) => cells.get(key) ?? ''), ...(isHigh ? [Number.isFinite(parts[0][2]) ? String(parts[0][2]) : ''] : [])], lines = rows.map(cellsOf);
      for (const line of lines) line.forEach((cell, k) => columns[k].see(cell));
      const used = columns.map((_, k) => k).filter((k) => names[k] === 'name' || !columns[k].isEmpty);
      return {
        geometry, extra: isTall && !isHigh ? 'Z' : '', height: isHigh ? names.at(-1) : '', fields: used.map((k) => columns[k].field),
        features: rows.map(({ parts }, i) => ({ shape: mapPoints(geometry, parts, ([x, y]) => [x, y]), values: used.map((k) => columns[k].valueOf(lines[i][k])) })),
      };
    });
  }
}

// ---- ファイル全体 ----

/**
 * KML か KMZ のファイルを読む → { sets: [{ geometry, fields, features, extra, height：点を置く高さ（標高）のフィールド }], notes：[読まなかったものの説明…], damage：壊れていたときの説明 }
 * progress：進み具合（core/turns.js）
 */
export async function readKml(file, progress) {
  const files = /\.kmz$/i.test(file.name) ? await unzip(file) : null, main = files ? files.find(({ path }) => /^doc\.kml$/i.test(path)) ?? files.find(({ name }) => /\.kml$/i.test(name)) : file;
  if (!main) throw new Problem('KMZ の中に、KML がありません。');
  const sets = new Sets(), counts = { empty: 0, overlays: 0, links: 0, high: 0, low: 0 }, visited = new Set(), rest = breather(progress);
  let isPartial = false;

  const take = (placemark, path) => {
    const shapes = [...placemark.children].flatMap(shapesOf), found = shapes.filter(([, part]) => part);
    if (!shapes.length || found.length < shapes.length) counts.empty++;
    if (!found.length) return;
    const attributes = attributesOf(placemark, path);
    for (const kind of new Set(found.map(([each]) => each))) sets.add(kind, found.filter(([each]) => each === kind).map(([, part]) => part), attributes);
    if (found.some(([kind, part]) => kind === 'point' && part[2])) counts[placemark.getElementsByTagNameNS('*', 'altitudeMode')[0]?.textContent.trim() === 'absolute' ? 'high' : 'low']++;
  };
  /** KMZ の中の、別の KML へのリンクなら、そのファイル */
  const linked = (node, from) => {
    const href = textOf(childrenOf(node, 'Link')[0] ?? childrenOf(node, 'Url')[0], 'href');
    if (!files || !href || /^[a-z][\w+.-]*:/i.test(href)) return null;
    const { pathname } = new URL(href, `zip:///${from.path}`);
    return files.find(({ path }) => /\.kml$/i.test(path) && new URL(path, 'zip:///').pathname === pathname) ?? null;
  };
  const walk = async (node, path, from, depth) => {
    for (const child of node.children) {
      const { localName } = child;
      if (localName === 'Placemark') {
        take(child, path.join(JOINT));
        await rest('図形と属性を読み込んでいます', 0.5);
      } else if (localName === 'Folder') await walk(child, [...path, textOf(child, 'name')].filter(Boolean), from, depth);
      else if (['Document', 'kml', 'Create'].includes(localName)) await walk(child, path, from, depth);
      else if (OVERLAYS.includes(localName)) counts.overlays++;
      else if (localName === 'NetworkLink') {
        const next = depth < DEEPEST && linked(child, from);
        if (next) await open(next, [...path, textOf(child, 'name')].filter(Boolean), depth + 1); else counts.links++;
      }
    }
  };
  const open = async (each, path, depth) => {
    if (visited.has(each)) return;
    visited.add(each);
    const { xml, isPartial: isCut } = parseKml(new Uint8Array(await each.arrayBuffer()));
    isPartial ||= isCut;
    await walk(xml, path, each, depth);
  };
  await open(main, [], 0);

  const result = sets.finish().map((set) => ({ ...set, height: counts.high && !counts.low ? set.height : '' }));       // 地面からの高さとして書かれたものは、標高ではない
  if (!result.length) {
    throw new Problem(counts.links ? 'データの本体がありません（インターネット上のデータへのリンクだけのファイルです）。Google Earth などで、本体を KML か KMZ に保存し直してください。'
      : counts.overlays ? '点・線・面がありません（画像の重ね合わせだけのファイルです）。' : '点・線・面が1つもありません。');
  }
  const notes = [[counts.empty, `図形を読み取れない地物 ${counts.empty} 件をスキップしました`], [counts.overlays, `画像の重ね合わせ（${counts.overlays} 件）は読み込んでいません`],
    [counts.links, `インターネット上のデータへのリンク（${counts.links} 件）は読み込んでいません`]].filter(([count]) => count).map(([, text]) => text);
  return { sets: result, notes, damage: isPartial ? 'ファイルが途中で壊れているため、読み取れた所までを表示しています。' : '' };
}
