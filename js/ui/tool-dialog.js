/**
 * 解析・変換のツールの設定の小窓。ツールの parameters から、入力欄を自動で作る。
 *  parameters = [{ id, type, label, value（はじめの値）, info（ⓘ に出す説明 [題, 段落…]）, shown(値) → 出すか, usable(値) → 使えるか（使えない間は、灰色にする）, below(値) → 欄の下に添える部品, … }]。info から後ろは省ける。
 *  label・options などの関数は、ほかの欄を変えるたびに呼ばれる。渡す「値」には、自分より前の欄までが入っている。
 *   'layer'　：レイヤを選ぶ。accepts(レイヤ) → 選べるか、prefer(project) → 選択中のレイヤが選べないときに、最初に選んでおくもの
 *   'source'：もとのデータを、レイヤか、ファイル（レイヤには加えない）から選ぶ。items(project) → [{ name, layers, label（一覧に出す文字。省くと name） }]、file：選べるファイル（open-files.js の PICK の名前）、none：「使わない」の文字（省くと、必ず選ぶ）
 *     　　　　 値は { name, layers, features（面のときの、対象の地物。選択した地物だけにもできる） }。使わないときと、まだ選んでいないときは null
 *   'crs'　 ：'source' の欄 of の座標系。情報から自動で決まり、選び直せる。geographic：緯度・経度も選べるか
 *   'number'：数字。min・max・choices（候補）・unit・example（空欄のときに見せる例）・recall(値) → 書き換えられるまで入れておく数（なければ null）・beside：欄の右に置く部品を作る関数
 *   'text'　：文字　／　'check'：チェック　／　'choice'：選択肢。options(値) → [[値, 文字]]
 *   'name'　：書き出すファイルとレイヤの名前。value(値) → 書き換えられるまで、自動で付ける名前。どのツールにも1つ必要
 *  レイヤ・座標系・名前と、forgets の付いた欄のほかは、前に使った値を覚えておく。
 */
import { getCrs, looksLonLat } from '../core/crs.js';
import { num } from '../core/format.js';
import { explain } from '../core/problem.js';
import { getSetting, setSetting } from '../core/settings.js';
import { canChooseFolder } from '../io/save-file.js';
import { CANCEL, openDialog, option } from './dialog.js';
import { crsOptions, lastCrs } from './dialogs.js';
import { h } from './dom.js';
import { info as infoButton } from './info.js';

const isKept = ({ type, forgets }) => !['layer', 'source', 'crs', 'name'].includes(type) && !forgets;
const textOf = (part, values) => (typeof part === 'function' ? part(values) : part);

/**
 * 1つの欄 (ツールの書いた設定, { project, selection, open, changed（値が変わったことを知らせる） }, 前に使った値)
 * → { input, read() → 値, sync(前の欄の値)（表示を合わせる）, problem(値) → 入れられない理由, note() → 名前のうしろに付ける文字, beside・below：右と下に置く部品, close()：小窓を閉じたとき }。sync から後ろは省ける
 */
const FIELDS = {
  layer({ accepts, prefer }, { project }) {
    const layers = project.layers.filter(accepts), first = accepts(project.selected ?? {}) ? project.selected : prefer?.(project);
    const input = h('select', {}, layers.map((layer, i) => option(i, layer.name, layer === first)));
    return { input, read: () => layers[input.value] };
  },
  source({ items, file, none, label }, { project, selection, open, changed }) {
    const list = items(project), found = [selection.layer, project.selected].map((wanted) => list.findIndex(({ layers }) => layers.includes(wanted))).find((at) => at >= 0);
    const input = h('select'), status = h('span.small', { role: 'status' }), part = h('input', { type: 'checkbox', checked: true, onchange: () => changed() }), partText = h('span'), partRow = h('label.check', {}, part, partText), leaving = new AbortController();
    let reading = false, known = {};
    const tell = (text, isTrouble = false) => { status.textContent = text; status.classList.toggle('problem', isTrouble); };
    const show = (at) => {
      input.replaceChildren(...(none ? [option('', none)] : list.length ? [] : [option('', 'ファイルを選んでください')]), ...list.map((item, i) => option(i, item.label ?? item.name)));
      input.value = at ?? '';
    };
    show(found ?? (list.length === 1 || (list.length && !none) ? 0 : undefined));                  // 省ける欄は、迷わず決められるときだけ、はじめから選んでおく
    /** 選んである面のレイヤで、選択されている地物（すべてか、なければ空） */
    const chosenIn = ({ layers }) => {
      const [layer] = layers, isPart = layers.length === 1 && layer.features && selection.layer?.data === layer.data && selection.features.size < layer.features.length;
      return isPart ? layer.features.filter((feature) => selection.features.has(feature)) : [];
    };
    const pick = async () => {
      if (reading) return;
      reading = true;
      tell('');
      try {
        const layers = await open(file, { signal: leaving.signal, onProgress: (text, ratio) => tell(`${text}（${Math.round(ratio * 100)}%）`) });
        if (layers.length) {
          const [{ name }] = layers;
          list.push({ name, layers, label: `${name}${layers.length > 1 ? ` ほか ${layers.length - 1}` : ''}（ファイル）` });
          show(list.length - 1);
        }
        tell(layers.map(({ data }) => data?.damage).filter(Boolean).join('\n'));
      } catch (error) {
        if (error.name === 'AbortError') return;
        tell(explain(error), true);                             // 前に選んであったものは、そのまま使える
      } finally {
        reading = false;
      }
      changed();
    };
    input.addEventListener('input', () => tell(''));
    return {
      input, beside: h('button', { type: 'button', onclick: pick }, 'ファイル…'), below: [status, partRow], close: () => leaving.abort(),
      read() {
        const item = list[input.value];
        if (!item) return null;
        const { name, layers } = item, isOnly = !partRow.hidden && part.checked;
        if (known.item !== item || known.isOnly !== isOnly) known = { item, isOnly, value: { name, layers, ...(layers[0].features && { features: isOnly ? chosenIn(item) : layers.flatMap(({ features }) => features) }) } };          // 同じものを選んでいる間は、同じ値を返す（面の広さなどを、何度も計算しないように）
        return known.value;
      },
      sync() {
        const item = list[input.value], count = item ? chosenIn(item).length : 0;
        partRow.hidden = !count;
        partText.textContent = `選択した地物だけ（${num(count)} 件）`;
      },
      problem: (value) => (reading ? 'ファイルを読み込んでいます。' : value || none ? '' : `「${label}」を選んでください。`),
    };
  },
  crs({ of, geographic = false }) {
    const input = h('select');
    let shown, own = null;
    return {
      input, read: () => +input.value || null,
      sync(values) {
        const source = values[of], layer = source?.layers[0] ?? null;
        if (layer === shown) return;
        shown = layer;
        own = layer?.epsg ?? null;
        const guess = own ?? (geographic && looksLonLat(layer?.sourceExtent) ? 4326 : lastCrs()), list = crsOptions(guess, geographic).filter(Boolean);
        input.replaceChildren(...list);
        if (+input.value !== guess) input.prepend(option(guess, `${getCrs(guess).name} EPSG:${guess}`, true));             // 一覧にない座標系（UTM など）
        input.disabled = !layer;
      },
      note: () => (!shown ? '' : !own ? '（情報がありません。選んでください）' : +input.value === own ? '（自動判定）' : '（手動）'),
    };
  },
  number({ id, min, max, choices, unit = '', label, example = '', recall, beside }, _, saved) {
    const list = choices && `tool-${id}`, input = h('input', { type: 'text', inputMode: 'decimal', value: saved ?? '', list, placeholder: example, autocomplete: 'off' });
    let isTyped = false;
    input.addEventListener('input', () => { isTyped = true; });
    return {
      input, beside: [choices && h('datalist', { id: list }, choices.map((value) => option(value, `${value} ${unit}`))), beside?.()],
      read: () => Number(input.value.normalize('NFKC').trim() || NaN),
      sync(values) { if (recall && !isTyped) input.value = recall(values) ?? ''; },
      problem: (value) => (value >= min && value <= max ? '' : `「${label}」は、${min}〜${max} の数字で入れてください。`),
    };
  },
  text(_, __, saved) {
    const input = h('input', { type: 'text', value: saved, autocomplete: 'off' });
    return { input, read: () => input.value.trim() };
  },
  check(_, __, saved) {
    const input = h('input', { type: 'checkbox', checked: saved });
    return { input, read: () => input.checked };
  },
  choice({ options }, _, saved) {
    const input = h('select');
    let shown = '', values = [], wanted = saved;
    return {
      input, read: () => values[input.value],
      sync(others) {
        const list = options(others), key = JSON.stringify(list);
        if (key === shown) return;
        wanted = values[input.value] ?? wanted;
        shown = key;
        values = list.map(([value]) => value);
        input.replaceChildren(...list.map(([, text], i) => option(i, text)));
        input.value = Math.max(0, values.indexOf(wanted));
      },
    };
  },
  name({ value }) {
    const input = h('input', { type: 'text', autocomplete: 'off' });
    let named = false;
    input.addEventListener('input', () => { named = true; });
    return { input, read: () => input.value.trim(), sync(others) { if (!named) input.value = value(others); }, problem: (name) => (name ? '' : '名前を入れてください。') };
  },
};

/** 1つの欄の、画面での並び：名前（と ⓘ）、入力欄（と、その右のもの）、下に添えるもの */
function rowOf({ spec, input, caption, beside, below, extra }) {
  if (spec.type === 'check') return h('label.check', {}, input, caption);
  input.id = `tool-field-${spec.id}`;
  return h('div.field', {}, h('div.with-info', {}, h('label', { htmlFor: input.id }, caption), spec.info && infoButton(...spec.info)), h('div.tool-input', {}, input, beside), below, extra);
}

/**
 * 設定を尋ねる → { 欄の id: 値 }（キャンセルは null）。出していない欄の値も入る
 * app = { project, selection, open(選べるファイル, { onProgress, signal }) → レイヤの一覧（loader.js の readAside） }
 */
export async function askTool(tool, app) {
  const saved = getSetting(`tool.${tool.id}`, {}), note = h('p.small'), problem = h('p.problem', { role: 'alert' });
  const context = { ...app, changed: () => refresh() };
  const fields = tool.parameters.map((spec) => ({ spec, ...FIELDS[spec.type](spec, context, (isKept(spec) ? saved[spec.id] : null) ?? spec.value), caption: h('span'), extra: h('div.small.tool-extra') }));
  const isShown = ({ spec }, values) => spec.shown?.(values) ?? true, isUsable = ({ spec }, values) => spec.usable?.(values) ?? true;
  const read = () => {
    const values = {};
    for (const { spec, read: readOne, sync } of fields) {      // 前の欄の値で、後ろの欄の選択肢や名前が決まる
      sync?.(values);
      values[spec.id] = readOne();
    }
    return values;
  };
  const wrong = (values) => fields.filter((field) => isShown(field, values) && isUsable(field, values)).map((field) => field.problem?.(values[field.spec.id])).find(Boolean) ?? '';
  const refresh = () => {
    const values = read();
    for (const field of fields) {
      const { spec, caption, row, extra, note: noteOf } = field;
      caption.textContent = textOf(spec.label, values) + (noteOf?.() ?? '');
      row.hidden = !isShown(field, values);
      if (spec.usable) field.input.disabled = !isUsable(field, values);
      extra.replaceChildren(...[spec.below?.(values) ?? []].flat());
    }
    problem.textContent = '';
    note.textContent = wrong(values) ? '' : tool.note?.(values) ?? '';
  };
  for (const field of fields) {
    field.row = rowOf(field);
    field.input.addEventListener('input', refresh);
  }
  refresh();
  const answer = await openDialog(tool.label, [fields.map(({ row }) => row), note, problem], [CANCEL, [tool.isExport ? '保存先を選ぶ…' : canChooseFolder() ? 'フォルダを選んで書き出す…' : '書き出す', () => {
    const values = read();
    problem.textContent = wrong(values) || (tool.check?.(values) ?? '');
    if (problem.textContent) return undefined;
    setSetting(`tool.${tool.id}`, Object.fromEntries(tool.parameters.filter(isKept).map(({ id }) => [id, values[id]])));
    return values;
  }, true]]);
  fields.forEach(({ close }) => close?.());
  return answer;
}
