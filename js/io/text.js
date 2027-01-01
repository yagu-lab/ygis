/** 文字コード（UTF-8 と Shift_JIS）の判別と変換 */

/** 属性や CSV を読むときに選べる文字コード（TextDecoder での名前 → 画面に出す名前） */
export const ENCODINGS = { 'utf-8': 'UTF-8', shift_jis: 'Shift_JIS', 'euc-jp': 'EUC-JP', 'utf-16': 'UTF-16' };
export const DBF_ENCODINGS = ['utf-8', 'shift_jis', 'euc-jp'];        // このうち、.dbf にあるもの

/** UTF-8 として正しいか。末尾で文字が途切れているのは許す（フィールドの長さで切られた .dbf があるため） */
export function isUtf8(bytes) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
    return true;
  } catch {
    return false;
  }
}

/** 文字コードを中身から判別して読む */
export const decodeText = (bytes) => new TextDecoder(isUtf8(bytes) ? 'utf-8' : 'shift_jis').decode(bytes);

/** 同じ形で、Shift_JIS には右側しかない文字（Mac で「から」「まいなす」を変換すると、左側になる）。右側にして書く */
const TWINS = { '\u301c': '\uff5e', '\u2212': '\uff0d', '\u2016': '\u2225', '\u2014': '\u2015', '\u00a5': '\uffe5', '\u00a2': '\uffe0', '\u00a3': '\uffe1', '\u00ac': '\uffe2' };      // 〜 − ‖ — ¥ ¢ £ ¬

let sjisTable = null;
/** Shift_JIS の対応表（文字 → バイト列）。ブラウザは読む機能しか持たないので、全コードを読ませて逆引きを作る */
function buildSjisTable() {
  const table = new Map(), decoder = new TextDecoder('shift_jis');
  for (let byte = 0; byte < 256; byte++) {
    if (byte < 0x80 || (byte >= 0xa1 && byte <= 0xdf)) table.set(decoder.decode(Uint8Array.of(byte)), [byte]);
  }
  for (let high = 0x81; high <= 0xfc; high++) {
    if (high >= 0xa0 && high <= 0xdf) continue;
    for (let low = 0x40; low <= 0xfc; low++) {
      const char = decoder.decode(Uint8Array.of(high, low));
      if ([...char].length === 1 && char !== '\ufffd' && !table.has(char)) table.set(char, [high, low]);
    }
  }
  for (const [char, twin] of Object.entries(TWINS)) if (!table.has(char)) table.set(char, table.get(twin));
  return table;
}

const toSjis = (char) => (sjisTable ??= buildSjisTable()).get(char);

/** Shift_JIS で書ける文字だけか（絵文字や、一部の人名漢字は書けない） */
export const fitsSjis = (text) => Array.from(text).every(toSjis);

/** 1文字ずつのバイト列にする（フィールドの長さで切るとき、文字の途中で切れないように） */
function encodeChars(text, encoding) {
  if (encoding === 'utf-8') {
    const encoder = new TextEncoder();
    return Array.from(text, (char) => encoder.encode(char));
  }
  return Array.from(text, (char) => toSjis(char) ?? [0x3f]);          // 表せない文字は「?」
}

/** 文字を、最大 limit バイトに収まるバイト列にする */
export function encodeText(text, encoding, limit = Infinity) {
  const out = [];
  for (const bytes of encodeChars(text, encoding)) {
    if (out.length + bytes.length > limit) break;
    out.push(...bytes);
  }
  return Uint8Array.from(out);
}
