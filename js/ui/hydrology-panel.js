/** 「水流・集水域解析」パネル：もとの DEM と解析範囲の選択、谷線・集水域の設定と、谷線・集水域・水の流れのボタン（計算の受け付けは js/app/hydrology.js） */
import { BASIN_NOTES, LINK_NOTES } from '../processing/hydrology.js';
import { option } from './dialog.js';
import { h } from './dom.js';
import { runAll } from './form-parts.js';
import { info } from './info.js';
import { mainButton } from './toolbar.js';

/** 数の欄の、使える範囲・矢印で増減する幅・候補 */
const LEAST = { min: 0.01, max: 1e5, step: 0.1, usual: [0.1, 0.5, 1, 5] };       // 谷線とみなす集水面積 ha
const REACH = { min: 0, max: 200, step: 1 };                                      // 近くの谷線に合わせる距離 m
const RAIN = { min: 0, max: 500, step: 1 }, RUNOFF = { min: 0, max: 1, step: 0.01 };

/** 選択肢が変わったときだけ、作り直す一覧。list = [[値, 文字]] */
function chooser(name, pick) {
  const node = h('select', { 'aria-label': name, onchange: () => pick(node.value) });
  let shown = '';
  return { node, show(list, value) {
    const key = JSON.stringify(list);
    if (key !== shown) node.replaceChildren(...list.map(([each, text]) => option(each, text)));
    shown = key;
    node.value = value;
  } };
}

/** ⓘ に出す、属性の対応表。notes = [[正式名称, シェイプファイルでの名前, 意味]] */
const fieldTable = (notes) => h('table.field-notes', {}, h('tr', {}, ['正式名称', 'シェイプファイル', '意味'].map((text) => h('th', {}, text))), notes.map((row) => h('tr', {}, row.map((text) => h('td', {}, text)))));

/** → パネルに入れる部品の一覧 */
export function buildHydrologyPanel({ project, selection, commands, hydrology }) {
  const { settings, range } = hydrology, updates = [], layerOf = (uid) => project.layers.find((layer) => layer.uid === uid) ?? null;
  /** 数の欄と、そのうしろの単位。空にできる欄（canClear）では、空は「決めていない」（null） */
  const numberInput = (key, name, unit, { min, max, step, usual = null }, canClear = false) => {
    const list = usual && `hydrology-${key}`;
    const input = h('input', { type: 'number', min: 0, max, step, list, 'aria-label': name, onchange: () => {
      const { value, valueAsNumber: number } = input;
      if (value ? number >= min && number <= max : canClear && !input.validity.badInput) hydrology.set({ [key]: value ? number : null }); else sync();
    } });
    const sync = () => { input.value = settings[key] ?? ''; };
    updates.push(sync);
    return h('span.measure', {}, input, usual && h('datalist', { id: list }, usual.map((value) => option(value, ''))), unit);
  };
  /** チェックの行。read() → 付いているか、write(付けたか) */
  const checkRow = (text, read, write) => {
    const input = h('input', { type: 'checkbox', onchange: () => write(input.checked) }), label = h('span', {}, text);
    updates.push(() => { input.checked = read(); });
    return h('label.check', {}, input, label);
  };
  const settingRow = (key, text) => checkRow(text, () => settings[key], (isOn) => hydrology.set({ [key]: isOn }));
  const buttonRow = (id) => h('div.buttons', {}, mainButton(commands, id));

  // もとの DEM と、解析範囲
  const dem = chooser('入力 DEM', (key) => hydrology.choose(key)), scale = chooser('計算の細かさ', (value) => hydrology.refine(+value)), empty = h('p.small', {}, 'DEM がありません。標高の GeoTIFF（.tif）を読み込んでください。');
  const scaleRow = h('div.named-select', {}, h('span.with-info', {}, '細かさ', info('計算の細かさ', '粗くすると、計算が速くなり、作業道のわだちのような細かい凸凹の影響も減ります。')), scale.node);
  const area = chooser('解析範囲', (uid) => range.choose(layerOf(uid))), trouble = h('p.problem', { role: 'alert' });
  const picked = checkRow('', () => !!range.spec?.picks, (isOn) => range.pick(isOn));
  const outside = h('div.with-info', {}, checkRow('範囲の外から流れ込む水も数える', () => !!range.spec?.whole, (isOn) => range.countOutside(isOn)), info('範囲の外から流れ込む水',
    'オン：範囲より上流に降った水も数えます。集水面積は、範囲を決めないときと同じ値になり、谷線・地点・水の流れだけが、範囲の中に限られます。集水域は、範囲の外の上流まで広がります。',
    'オフ：範囲の中に降った水だけを数えます。範囲の外を、DEM がない所とみなして計算します。'));
  const areaRow = h('div.named-select', {}, h('span.with-info', {}, '解析範囲', info('解析範囲（任意）', '選んだポリゴンの中だけで、谷線・集水域・水の流れを求めます。読み込んである面のレイヤ（シェイプファイル・GeoJSON など）から選びます。',
    '先に「地物を選択」で面を選んでおくと、「選択した地物だけ」にもできます。')), area.node);

  // 集水域：地図のクリックと、点のレイヤからの一括
  const points = chooser('点のレイヤ', (uid) => hydrology.choosePoints(layerOf(uid)));
  const discharge = h('div.pair-row', {}, h('label.amount', {}, '雨の強さ', numberInput('rain', '雨の強さ（mm/h）', 'mm/h', RAIN, true)), h('label.amount', {}, '流出係数', numberInput('runoff', '流出係数', '', RUNOFF, true)));
  updates.push(() => { discharge.hidden = !settings.discharge; });

  const parts = h('fieldset.plain', {},
    h('fieldset', {}, h('legend', {}, '谷線', info('谷線', '水の集まる面積が、決めた広さを超えた所を線（流路網）にします。小さくするほど細かい沢まで出ます。',
      '「谷線」を押すと、地図に描いて、小窓に次数ごとの本数・延長・平均勾配を出します。小窓を閉じると消えます。残すときは、小窓の「レイヤに保存…」を押します。',
      '本数は、同じ次数の谷がつながっている間を1本と数えます。レイヤには、合流点ごとに区切った線で入ります。谷密度は、1 ha あたりの谷の延長です。',
      '属性には、次数・集水面積・延長・上端標高・下端標高・平均勾配が入ります。シェイプファイルでは、名前が半角10文字までなので、次のように短くなります。', fieldTable(LINK_NOTES))),
      h('label.amount', {}, '集水面積', numberInput('least', '谷線とみなす集水面積（ha）', 'ha 以上', LEAST)), buttonRow('streams')),
    h('fieldset', {}, h('legend', {}, '集水域', info('集水域', '選んだ地点に水が集まってくる範囲（流域界）と、その面積を求めます。道路の下の管のように、DEM に写らない水の通り道は、反映されません。',
      '属性の「移動_m」（スナップ距離）は、クリックした地点から、一番近い谷線へ自動で動かした距離です。谷線の上にちょうど落としたときは 0 m になります。',
      'シェイプファイルでは、名前が半角10文字までなので、次のように短くなります。', fieldTable(BASIN_NOTES))),
      h('div.amount', {}, settingRow('snaps', '近くの谷線に合わせる'), h('span.with-info', {}, numberInput('reach', '合わせる距離（m）', 'm', REACH), info('近くの谷線に合わせる', '地点が少しずれていても、この距離の中で一番近い谷線に合わせます。動かした距離は、属性の「移動_m」に残ります。',
        '地図に谷線（「谷線」で出したものか、谷線のレイヤ）が見えていれば、その線に合わせます。なければ、計算で求めた谷線に合わせ、目安の破線（吸着ガイド）を、カーソルのまわりにだけ出します。ガイドは、道具を使っている間だけのもので、レイヤにはなりません。'))),
      h('div.with-info', {}, settingRow('discharge', '最大流量の目安を加える'), info('最大流量の目安（合理式）', '大雨のときに、一番多く流れる量（最大流量・ピーク流量）の目安です。平均流量ではありません。',
        '最大流量（m³/s）＝ 流出係数 × 雨の強さ（mm/h）× 集水面積（ha）÷ 360', '流出係数の目安：林地 0.6〜0.7、草地 0.7〜0.8、裸地・舗装 0.8〜0.9（一般的な値）。設計には、使う基準の値を入れてください。')),
      discharge, buttonRow('basinTool'),
      h('div.named-select', {}, h('span.with-info', {}, '点のレイヤ', info('点のレイヤから一括で作成', '用意しておいた点のレイヤ（調査点・構造物の計画点など）の、すべての点の集水域を、まとめて作ります。点の属性は、そのまま引き継ぎます。')), points.node), buttonRow('makeBasins')),
    h('fieldset', {}, h('legend', {}, '水の流れ', info('水の流れ', '雨水が流れ下る様子を、粒の動きで見せるレイヤです。印刷には出ません。', '粒の数・速さ・色は、レイヤを選んで、「プロパティ」パネルで変えられます。')), buttonRow('addFlow')));

  updates.push(() => {
    const { choice, source, scales, pointLayers } = hydrology, { spec, layers, layer: limited, pickCount } = range;
    empty.hidden = !!choice;
    dem.node.parentElement.hidden = areaRow.hidden = parts.hidden = !choice;
    scaleRow.hidden = scales.length < 2;
    if (choice) {
      dem.show(hydrology.choices.map(({ key, label }) => [key, label]), choice.key);
      scale.show(scales, source.scale);
    }
    area.show([['', 'DEM 全体'], ...new Set([...layers, ...(limited ? [limited] : [])])].map((item) => (item.uid ? [item.uid, item.name] : item)), limited?.uid ?? '');          // 選んだレイヤは、ファイルが見つからなくても、一覧に残す
    outside.hidden = !choice || !spec;
    picked.hidden = !choice || !spec || !pickCount;
    picked.lastChild.textContent = `選択した地物だけ（${pickCount} 件）`;
    trouble.textContent = source?.shape?.problem ?? '';
    points.show(pointLayers.length ? pointLayers.map(({ uid, name }) => [uid, name]) : [['', 'なし']], hydrology.points?.uid ?? '');
    points.node.disabled = !pointLayers.length;
  });
  const node = h('div.property-body.hydrology', {}, empty, h('label.named-select', {}, '入力 DEM', dem.node), areaRow, picked, outside, trouble, scaleRow, parts), sync = runAll(updates);
  hydrology.on('change', sync);
  selection.on('change', sync);
  for (const type of ['selection', 'style']) project.on(type, sync);
  sync();
  return node;
}
