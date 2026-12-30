/** ZIP の読み書き（ブラウザに備わっている圧縮機能を使う） */
import { Problem } from '../core/problem.js';
import { decodeText } from './text.js';

const pipe = async (bytes, transform) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(transform)).arrayBuffer());

/** ZIP の中のファイル → File の一覧（フォルダと、Mac が付ける余分なファイルは除く）。path に、ZIP の中のフォルダを含めた名前を持たせる */
export async function unzip(archive) {
  const bytes = new Uint8Array(await archive.arrayBuffer());
  const view = new DataView(bytes.buffer);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Problem('ZIP として読み取れません。壊れている可能性があります。');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Problem('この ZIP ファイルの形式には対応していません。');
    const flags = view.getUint16(at + 8, true), method = view.getUint16(at + 10, true), size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true), extra = view.getUint16(at + 30, true), comment = view.getUint16(at + 32, true);
    const head = view.getUint32(at + 42, true);
    const nameBytes = bytes.subarray(at + 46, at + 46 + nameLength);
    const path = flags & 0x800 ? new TextDecoder().decode(nameBytes) : decodeText(nameBytes);
    at += 46 + nameLength + extra + comment;
    if (/\/$|(^|\/)(__MACOSX\/|\._|\.DS_Store)/.test(path)) continue;
    if (flags & 1) throw new Problem('パスワード付きの ZIP ファイルは開けません。');
    if (method !== 0 && method !== 8) throw new Problem('この ZIP ファイルの圧縮形式には対応していません。');
    const start = head + 30 + view.getUint16(head + 26, true) + view.getUint16(head + 28, true);
    const packed = bytes.subarray(start, start + size);
    const file = new File([method ? await pipe(packed, new DecompressionStream('deflate-raw')) : packed], path.split('/').pop());
    files.push(Object.assign(file, { path }));
  }
  return files;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
/** 中身の検査に使う数（ZIP と PNG で共通） */
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** [{ name, bytes }] → ZIP（Blob） */
export async function zip(entries) {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [], directory = [];
  let offset = 0;
  for (const { name, bytes } of entries) {
    const nameBytes = new TextEncoder().encode(name);
    const packed = await pipe(bytes, new CompressionStream('deflate-raw'));
    // 個別の見出しと目録で共通の部分（文字コードは UTF-8、圧縮は Deflate）
    const common = new DataView(new ArrayBuffer(26));
    [[0, 20], [2, 0x800], [4, 8], [6, time], [8, date], [22, nameBytes.length]].forEach(([k, v]) => common.setUint16(k, v, true));
    [[10, crc32(bytes)], [14, packed.length], [18, bytes.length]].forEach(([k, v]) => common.setUint32(k, v, true));
    parts.push(Uint8Array.of(0x50, 0x4b, 3, 4), common.buffer, nameBytes, packed);
    const tail = new DataView(new ArrayBuffer(14));
    tail.setUint32(6, 0o100644 * 0x10000, true);          // ふつうに読み書きできるファイル
    tail.setUint32(10, offset, true);
    // 「Unix 系で作った」と書く（MS-DOS と書くと、Mac の unzip で日本語のファイル名が化ける）
    directory.push(Uint8Array.of(0x50, 0x4b, 1, 2, 20, 3), common.buffer, tail.buffer, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const size = directory.reduce((sum, part) => sum + part.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end.buffer], { type: 'application/zip' });
}
