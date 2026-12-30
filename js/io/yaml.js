/**
 * 設定を、人が読める文字（YAML）にして書く・読む。スタイルファイル（style-file.js）に要る書き方だけに対応する：
 *  「名前: 値」の行、字下げによる入れ子、「- 」で始まる一覧、1行の [ ] と { }、文字・数・true／false、「#」から後ろの説明。
 */
import { Problem } from '../core/problem.js';

const RESERVED = /^(true|false|null|yes|no|on|off|y|n)$/i;            // 引用符がないと、文字ではなく別の意味に読まれる語
const isGroup = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// ---- 書く ----

const scalar = (value) => (typeof value !== 'string' || (/^[a-z][\w-]*$/i.test(value) && !RESERVED.test(value)) ? String(value) : JSON.stringify(value));
const inline = (value) => (Array.isArray(value) ? `[${value.map(inline).join(', ')}]` : scalar(value));

/** data（入れ子にできる設定）→ 行の一覧。notes：{ 名前: 後ろに添える説明 }。中の項目だけに付ける説明は「外の名前.名前」と書く。outer：外の名前 */
export function yamlLines(data, notes = {}, outer = '') {
  const indent = (lines) => lines.map((line) => `  ${line}`);
  return Object.entries(data).flatMap(([name, value]) => {
    const text = notes[`${outer}.${name}`] ?? notes[name], note = text ? `  # ${text}` : '';
    if (isGroup(value)) return [`${name}:${note}`, ...indent(yamlLines(value, notes, name))];
    if (!Array.isArray(value) || !value.some(isGroup)) return [`${name}: ${inline(value)}${note}`];
    return [`${name}:${note}`, ...value.flatMap((item) => indent(yamlLines(item)).map((line, k) => `  ${k ? line : `- ${line.trimStart()}`}`))];
  });
}

// ---- 読む ----

const COLOR = /^#[0-9a-f]{6}(?=[\s,\]}]|$)/i;                          // 引用符を付け忘れた色は、説明の始まりとみなさない
const NUMBER = /^[-+]?(?!0\d)(\d+(\.\d*)?|\.\d+)(e[-+]?\d+)?$/i;       // 001 のような番号は、文字のまま読む

const NAMED = /^("[^"]*"|'[^']*'|[^"':[{][^:]*):(?=\s|$)/, LISTED = /^-(\s|$)/;      // 「名前:」で始まる行、「- 」で始まる行
const UNEVEN = '字下げ（行の始めの空白）がそろっていない';

/** 行の後ろの説明（# …）を除く */
function withoutNote(line) {
  let kept = '';
  for (const [part] of line.matchAll(/"(?:[^"\\]|\\.)*"|'[^']*'|[^"'#]+|./g)) {
    if (part === '#' && /(^|\s)$/.test(kept) && !COLOR.test(line.slice(kept.length))) break;
    kept += part;
  }
  return kept.trimEnd();
}

function plain(text) {
  if (/^(true|false)$/i.test(text)) return text.toLowerCase() === 'true';
  if (/^(null|~|)$/i.test(text)) return null;
  return NUMBER.test(text) ? Number(text) : text;
}

/** 1行の中の値：文字・数・[ ]・{ } */
function readValue(text) {
  let at = 0;
  const skip = () => { while (text[at] === ' ') at++; };
  const quoted = () => {
    const [found] = text.slice(at).match(/^"(?:[^"\\]|\\.)*"|^'(?:[^']|'')*'/) ?? [];
    if (!found) throw new Problem('引用符が閉じていない');
    at += found.length;
    if (found[0] === "'") return found.slice(1, -1).replaceAll("''", "'");
    try { return JSON.parse(found); } catch { throw new Problem('引用符の中に、使えない書き方がある'); }
  };
  const item = (inside) => {
    skip();
    const first = text[at];
    if (first === '"' || first === "'") return quoted();
    if (first === '[' || first === '{') return list(first === '{');
    const [found] = text.slice(at).match(inside ? /^[^,\]}]*/ : /^.*/);
    at += found.length;
    return plain(found.trim());
  };
  const list = (isNamed) => {
    const items = [], end = isNamed ? '}' : ']';
    for (at++, skip(); text[at] !== end; skip()) {
      if (at >= text.length) throw new Problem('かっこが閉じていない');
      if (isNamed) {
        const [found, name] = text.slice(at).match(/^["']?([^"':,}]+)["']?\s*:/) ?? [];
        if (!found) throw new Problem('「名前: 値」の形になっていない');
        at += found.length;
        items.push([name.trim(), item(true)]);
      } else items.push(item(true));
      skip();
      if (text[at] === ',') at++;
    }
    at++;
    return isNamed ? Object.fromEntries(items) : items;
  };
  const value = item(false);
  skip();
  if (at < text.length) throw new Problem('値の後ろに、余分な文字がある');
  return value;
}

/** YAML の文字 → 設定。読めない書き方なら、行の番号を付けたエラー */
export function readYaml(text) {
  const rows = text.replace(/^\uFEFF/, '').split(/\r\n?|\n/).map((line, k) => ({ line: k + 1, text: withoutNote(line) }))
    .filter((row) => row.text.trim() && !/^(---|\.\.\.)/.test(row.text)).map(({ line, text: all }) => ({ line, depth: all.length - all.trimStart().length, text: all.trimStart() }));
  let at = 0;
  const refuse = ({ line }, reason) => { throw new Problem(`${line} 行目：${reason}`); };
  const valueOf = (row, rest) => { try { return readValue(rest); } catch (error) { return refuse(row, error.message); } };
  /** depth の深さにそろった、ひとまとまり（「名前: 値」の並びか、「- 」の一覧） */
  const block = (depth) => {
    const isList = LISTED.test(rows[at].text), items = [];
    while (at < rows.length && rows[at].depth === depth && LISTED.test(rows[at].text) === isList) {
      const row = rows[at];
      if (isList) {
        const rest = row.text.slice(1).trimStart(), inner = depth + row.text.length - rest.length;
        if (!rest) { at++; items.push(below(depth)); continue; }
        if (!NAMED.test(rest) && !LISTED.test(rest)) { at++; items.push(valueOf(row, rest)); continue; }
        rows[at] = { line: row.line, depth: inner, text: rest };        // 「- 」の後ろを、1段深い行とみなす
        items.push(block(inner));
        continue;
      }
      const [found, name] = row.text.match(NAMED) ?? refuse(row, '「名前: 値」の形になっていない');
      const rest = row.text.slice(found.length).trim();
      at++;
      items.push([name.replace(/^["']|["']\s*$/g, '').trim(), rest ? valueOf(row, rest) : below(depth, true)]);
    }
    if (rows[at]?.depth > depth) refuse(rows[at], UNEVEN);
    return isList ? items : Object.fromEntries(items);
  };
  /** 次の行が、より深ければ、その中身（なければ null）。listToo：同じ深さの「- 」の一覧も、中身とみなす */
  const below = (depth, listToo = false) => {
    const next = rows[at];
    return next && (next.depth > depth || (listToo && next.depth === depth && LISTED.test(next.text))) ? block(next.depth) : null;
  };
  if (!rows.length) return {};
  const data = block(rows[0].depth);
  if (at < rows.length) refuse(rows[at], UNEVEN);
  return data;
}
