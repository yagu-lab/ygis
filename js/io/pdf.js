/** PDF ファイルを組み立てる部品：GeoPDF（geopdf.js）と、印刷レイアウトのエクスポート（sheet-pdf.js）で共通に使う */

export const POINTS = 72;              // PDF の長さの単位（1/72 インチ）

/** 数を、PDF に書ける形にする（1e-7 のような書き方は使えない。余分な 0 は付けない） */
export const real = (value, digits) => value.toFixed(digits).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '').replace(/^-0$/, '0');
export const list = (values, digits) => `[${values.map((value) => real(value, digits)).join(' ')}]`;
/** 半角の文字列 */
export const ascii = (text) => `(${text.replace(/[\\()]/g, '\\$&')})`;
/** 日本語も入る文字列（UTF-16） */
const unicode = (text) => `<FEFF${Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).padStart(4, '0')).join('').toUpperCase()}>`;

function stamp(now) {
  const two = (value) => String(value).padStart(2, '0'), offset = -now.getTimezoneOffset(), ahead = Math.abs(offset);
  return `(D:${now.getFullYear()}${[now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join('')}${offset < 0 ? '-' : '+'}${two(Math.floor(ahead / 60))}'${two(ahead % 60)}')`;
}

/** 部品（オブジェクト）を、番号順（1 から）に書き足していく。1番は、文書の入り口（Catalog）にすること */
export class PdfFile {
  #parts = [];
  #starts = [];                        // 部品ごとの、ファイルの先頭からの位置
  #length = 0;
  #info = 0;

  constructor() {
    this.#put('%PDF-1.7\n%');
    this.#put(new Blob([Uint8Array.of(0xE2, 0xE3, 0xCF, 0xD3, 0x0A)]));      // 「文字だけのファイルではない」という印
  }

  #put(part) {
    this.#parts.push(part);
    this.#length += part.size ?? part.length;
  }

  /** stream：中身のデータ（半角の文字か Blob） */
  object(dictionary, stream = null) {
    this.#starts.push(this.#length);
    this.#put(`${this.#starts.length} 0 obj\n${dictionary}\n`);
    if (stream !== null) { this.#put('stream\n'); this.#put(stream); this.#put('\nendstream\n'); }
    this.#put('endobj\n');
  }

  /** 題と、作った日時 */
  info(title) {
    this.object(`<< /Title ${unicode(title)} /Creator (YGIS) /Producer (YGIS) /CreationDate ${stamp(new Date())} >>`);
    this.#info = this.#starts.length;
  }

  /** JPEG の画像 */
  jpeg(blob, width, height) { this.object(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${blob.size} >>`, blob); }

  /** 書き終える → PDF（Blob） */
  finish() {
    const table = this.#length, count = this.#starts.length + 1;
    this.#put(`xref\n0 ${count}\n0000000000 65535 f \n${this.#starts.map((start) => `${String(start).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${count} /Root 1 0 R /Info ${this.#info} 0 R >>\nstartxref\n${table}\n%%EOF\n`);
    return new Blob(this.#parts, { type: 'application/pdf' });
  }
}
