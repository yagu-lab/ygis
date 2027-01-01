/** 属性テーブル（.dbf）の読み書き */
import { clamp } from '../core/format.js';
import { encodeText, fitsSjis, isUtf8 } from './text.js';

const LDID_SJIS = 0x13;             // 見出しに書く、文字コードが Shift_JIS という印

/** 半角の空白と、終わりの 0 を取り除いた範囲。keepStart なら、前の空白は残す */
function trim(bytes, keepStart = false) {
  let start = 0, end = bytes.indexOf(0);
  if (end < 0) end = bytes.length;
  while (end > start && bytes[end - 1] === 32) end--;
  while (!keepStart && start < end && bytes[start] === 32) start++;
  return bytes.subarray(start, end);
}

/**
 * .dbf を読む → { fields: [{ name, type, length, decimals }], records: [値の並び（削除された行は null）], encoding }。属性テーブルとして読み取れなければ null
 * 文字コードは中身を調べて決める：UTF-8 として正しければ UTF-8、そうでなければ Shift_JIS（.cpg に別の日本語コードがあればそれ）。
 */
export function readDbf(buffer, cpg = '') {
  if (buffer.byteLength < 33) return null;
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  const headerLength = view.getUint16(8, true), recordLength = view.getUint16(10, true);
  if (headerLength < 33 || headerLength > bytes.length || !recordLength) return null;
  const count = Math.min(view.getUint32(4, true), Math.floor((bytes.length - headerLength) / recordLength)), raw = [];
  for (let at = 32, offset = 1; at + 32 <= headerLength && bytes[at] !== 0x0d; at += 32) {
    const field = { nameBytes: trim(bytes.subarray(at, at + 11)), type: String.fromCharCode(bytes[at + 11]), length: bytes[at + 16], decimals: bytes[at + 17], offset };
    if (field.type === 'C') { field.length += field.decimals * 256; field.decimals = 0; }   // 255 バイトを超える文字のフィールド
    offset += field.length;
    if (offset > recordLength || !/[@+A-Z]/i.test(field.type)) return null;
    raw.push(field);
  }
  const cell = (row, field) => {
    const start = headerLength + row * recordLength + field.offset;
    return bytes.subarray(start, start + field.length);
  };

  const isAscii = (data) => data.every((byte) => byte < 0x80);
  let utf8 = raw.every((field) => isUtf8(field.nameBytes));
  const texts = raw.filter((field) => field.type === 'C');
  for (let row = 0; row < count && utf8; row++) utf8 = texts.every((field) => isUtf8(trim(cell(row, field))));
  // 半角の英数字だけなら、どちらの文字コードとも読める。編集で漢字を入れたときに合うよう、.cpg と見出しの印に従う
  const plain = utf8 && raw.every((field) => isAscii(field.nameBytes)) && isAscii(bytes.subarray(headerLength, headerLength + count * recordLength));
  const saysSjis = /932|s-?jis|shift/i.test(cpg) || (!cpg.trim() && bytes[29] === LDID_SJIS);
  const encoding = utf8 && !(plain && saysSjis) ? 'utf-8' : /euc/i.test(cpg) ? 'euc-jp' : 'shift_jis';
  const decoder = new TextDecoder(encoding), ascii = new TextDecoder('ascii');
  const toText = (data) => decoder.decode(data).replace(/\ufffd$/, '');      // フィールドの長さで切られた、最後の半端な文字は除く

  const parse = (row, field) => {
    const data = cell(row, field);
    if (field.type === 'I' || field.type === 'B' || field.type === 'O') {
      const box = new DataView(data.buffer, data.byteOffset, data.byteLength);
      return field.type === 'I' ? box.getInt32(0, true) : box.getFloat64(0, true);
    }
    const body = trim(data, field.type === 'C');
    if (!body.length) return null;
    if (field.type === 'C') return toText(body);
    const text = ascii.decode(body);
    if (field.type === 'N' || field.type === 'F') {
      const value = Number(text);
      if (!Number.isFinite(value)) return null;                 // 「****」など
      return Number.isInteger(value) && !Number.isSafeInteger(value) ? text : value;   // けた数の多い番号は、そのまま文字で持つ
    }
    if (field.type === 'D') return /^\d{8}$/.test(text) && Number(text) ? `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6)}` : null;           // 「00000000」は、空欄（QGIS などが書く形）
    if (field.type === 'L') return /[TtYy]/.test(text) ? true : /[FfNn]/.test(text) ? false : null;
    return text;
  };
  const records = [];
  for (let row = 0; row < count; row++) {
    records.push(bytes[headerLength + row * recordLength] === 0x2a ? null : raw.map((field) => parse(row, field)));
  }
  return { fields: raw.map((field) => ({ name: toText(field.nameBytes), type: field.type, length: field.length, decimals: field.decimals })), records, encoding };
}

const NAME_BYTES = 10;              // フィールド名の長さの上限（.dbf の決まり）
/** フィールド名が、その文字コードで、上限より長いか */
export const isLongName = (name, encoding) => encodeText(name, encoding).length > NAME_BYTES;
/** フィールド名の長さの上限の、書き方と、その例 */
export const nameLimit = (encoding) => `漢字${encoding === 'shift_jis' ? 5 : 3}文字（半角${NAME_BYTES}文字）`;
export const nameExample = (encoding) => `例：兵庫県行政界 → ${encoding === 'shift_jis' ? '兵庫県行政' : '兵庫県'}`;
/** 決まりより長い名前のうち、終わりを切ると意味が分からなくなるもの → 代わりの名前（水流・集水域解析のフィールド） */
const SHORTER = {
  集水面積_m2: '面積_m2', 集水面積_ha: '面積_ha', 最高標高_m: '最高_m', 流出口標高_m: '出口_m', 比高差_m: '比高_m', 平均傾斜_deg: '傾斜_deg', 最遠流路長_m: '流路_m', スナップ距離_m: '移動_m',
  上端標高_m: '上端_m', 下端標高_m: '下端_m', 平均勾配_deg: '勾配_deg', 雨量強度_mmh: '雨量_mmh', 流出係数: '係数', 最大流量_m3s: '流量_m3s', 洪水流量_m3s: '流量_m3s',          // 洪水流量：Ver.0.46 での、最大流量の名前
};
/** 決まりより長い名前の、代わりの名前（決めてあるものだけ。なければ、そのまま） */
export const shortName = (name) => SHORTER[name] ?? name;
export const TEXT_BYTES = 254;      // 文字のフィールドの長さの上限

/** フィールド名と値のすべての文字を、その文字コードで書けるか（書けない文字は「?」になってしまう） */
export const fitsEncoding = (fields, rows, encoding) => encoding !== 'shift_jis'
  || (fields.every((field) => fitsSjis(field.name)) && rows.every((row) => row.every((value) => typeof value !== 'string' || fitsSjis(value))));

/** 書き出すときの文字コード：もとが Shift_JIS で、そのまま書けるなら Shift_JIS、そうでなければ UTF-8 */
export const encodingFor = ({ encoding, fields }, rows) => (encoding === 'shift_jis' && fitsEncoding(fields, rows, encoding) ? encoding : 'utf-8');

/** 値を、フィールドの幅に合わせた文字にする */
function formatValue(value, { type, length, decimals }) {
  if (value === null || value === undefined) return type === 'L' ? '?' : '';           // ブール値の空欄を空白で書くと、QGIS では「いいえ」になる
  if (type === 'D') return String(value).replaceAll('-', '').slice(0, 8);
  if (type === 'L') return value ? 'T' : 'F';
  if (type === 'C') return String(value);
  const text = typeof value === 'number' ? value.toFixed(decimals) : String(value);
  return text.length <= length ? text : typeof value === 'number' ? value.toPrecision(Math.max(1, length - 7)).slice(0, length) : text.slice(0, length);
}

/** 数の、小数点より下のけた数 */
const placesOf = (value) => String(value).split('.')[1]?.length ?? 0;

/** 値の並びに合わせて、書き出すフィールドの型と幅を決める。isCut：長すぎて、終わりが切れる文字があるか */
function plan(field, values, encoding) {
  const present = values.filter((v) => v !== null && v !== undefined);
  if (field.type === 'D' || field.type === 'L') return { ...field, length: field.type === 'D' ? 8 : 1, decimals: 0 };
  if (field.type === 'C') {
    const need = present.reduce((max, v) => Math.max(max, encodeText(String(v), encoding).length), 1);
    return { type: 'C', length: Math.min(TEXT_BYTES, Math.max(need, field.length ?? 0)), decimals: 0, isCut: need > TEXT_BYTES };
  }
  const integer = present.every((v) => typeof v === 'string' || Number.isInteger(v));
  const decimals = field.decimals || (integer ? 0 : clamp(present.reduce((max, v) => Math.max(max, placesOf(v)), 0), 6, 10));       // 緯度・経度の値は、6けたでは 10 cm ほど丸まってしまう
  const need = present.reduce((max, v) => Math.max(max, (typeof v === 'number' ? v.toFixed(decimals) : String(v)).length), 1);
  const own = field.length ?? 0;                 // QGIS が作る小数のフィールドは、決まりの20けたより長い（24けたなど）
  return { type: 'N', length: Math.min(Math.max(20, own), Math.max(need, own)), decimals };
}

/** .dbf に書くときの、フィールドの名前（長いものは短くし、重なるものには番号を付ける） → [{ name, bytes }] */
export function writtenNames(fields, encoding) {
  const used = new Set(), decoder = new TextDecoder(encoding);
  return fields.map(({ name: full }) => {
    const name = isLongName(full, encoding) ? shortName(full) : full;
    let bytes = encodeText(name, encoding, NAME_BYTES);
    for (let k = 1; used.has(decoder.decode(bytes).toUpperCase()); k++) {
      const suffix = `_${k}`;
      bytes = encodeText(decoder.decode(encodeText(name, encoding, NAME_BYTES - suffix.length)) + suffix, encoding, NAME_BYTES);
    }
    const written = decoder.decode(bytes);
    used.add(written.toUpperCase());
    return { name: written, bytes };
  });
}

/** 変わる名前 → [[元の名前, 書き出す名前]…] */
export const renamedIn = (fields, names) => fields.flatMap(({ name }, k) => (name === names[k].name ? [] : [[name, names[k].name]]));

/**
 * .dbf を作る。fields = [{ name, type, length, decimals }]、rows = [値の並び]
 * → { bytes, renamed：短くしたフィールド名 [[元の名前, 書き出した名前]], cut：長すぎて、終わりを切った文字のあるフィールドの名前 }
 */
export function writeDbf(fields, rows, encoding) {
  // フィールドが1つもない .dbf は多くの GIS で開けないので、番号のフィールドを付ける
  if (!fields.length) return writeDbf([{ name: 'id', type: 'N', length: 10, decimals: 0 }], rows.map((_, i) => [i + 1]), encoding);
  const names = writtenNames(fields, encoding), plans = fields.map((field, k) => plan(field, rows.map((row) => row[k]), encoding));
  const recordLength = 1 + plans.reduce((sum, p) => sum + p.length, 0), headerLength = 33 + fields.length * 32;
  const bytes = new Uint8Array(headerLength + rows.length * recordLength + 1).fill(32, headerLength), view = new DataView(bytes.buffer);
  const now = new Date();
  bytes.set([3, now.getFullYear() - 1900, now.getMonth() + 1, now.getDate()]);
  view.setUint32(4, rows.length, true);
  view.setUint16(8, headerLength, true);
  view.setUint16(10, recordLength, true);
  bytes[29] = encoding === 'shift_jis' ? LDID_SJIS : 0;
  plans.forEach((p, k) => {
    const at = 32 + k * 32;
    bytes.set(names[k].bytes, at);
    bytes[at + 11] = p.type.charCodeAt(0);
    bytes[at + 16] = p.length;
    bytes[at + 17] = p.decimals;
  });
  bytes[headerLength - 1] = 0x0d;
  rows.forEach((row, r) => {
    let at = headerLength + r * recordLength + 1;
    plans.forEach((p, k) => {
      const cell = encodeText(formatValue(row[k], p), encoding, p.length);
      bytes.set(cell, p.type === 'N' ? at + p.length - cell.length : at);   // 数字は右づめ
      at += p.length;
    });
  });
  bytes[bytes.length - 1] = 0x1a;
  return { bytes, renamed: renamedIn(fields, names), cut: fields.filter((_, k) => plans[k].isCut).map(({ name }) => name) };
}
