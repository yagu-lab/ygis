/** 付属のサンプルデータの選択と、出典の表示 */
import { SAMPLES } from '../core/samples.js';
import { CANCEL, openDialog } from './dialog.js';
import { h } from './dom.js';
import { icon } from './icons.js';

const NOTICE = '以下の著作物を改変して利用しています。', LICENSE_PAGE = 'https://creativecommons.org/licenses/by/4.0/deed.ja';
/** サンプルごとの出典と、共通のライセンス */
export const sampleCredits = () => h('div.sample-credits', {},
  SAMPLES.map(({ title, works }) => h('div', {}, h('strong', {}, `【${title} 出典】`), h('p', {}, `このサンプルは、${NOTICE}`), works.map((work) => h('p', {}, work)))),
  h('p', {}, 'ライセンス：', h('a', { href: LICENSE_PAGE, target: '_blank', rel: 'noopener' }, 'クリエイティブ・コモンズ 表示 4.0 国際（CC BY 4.0）')));

/** いくつかのサンプルの出典を、1つにまとめたもの（同じ著作物は、1度だけ出す） */
const credits = (samples) => [h('p', {}, `【${samples.map(({ title }) => title).join('・')} 出典】このサンプルは、${NOTICE}`), h('ul', {}, [...new Set(samples.flatMap(({ works }) => works))].map((work) => h('li', {}, work)))];

/** 読み込むサンプルを選んでもらう → SAMPLES のうち、選んだもの（キャンセルは null）。isLoaded(url)：もう読み込んであるか */
export function askSamples(isLoaded) {
  const problem = h('p.problem', { role: 'alert' });
  const rows = SAMPLES.map((sample) => {
    const loaded = isLoaded(sample.url), check = h('input', { type: 'checkbox', checked: loaded || sample.kind === 'dem', disabled: loaded, onchange: () => { problem.textContent = ''; } });
    return { sample, check, loaded, node: h('label.sample-row', {}, check, icon(sample.icon), h('span', {}, h('strong', {}, sample.name), h('span.small', {}, loaded ? '読み込み済み' : sample.about))) };
  });
  const chosen = () => rows.filter(({ check, loaded }) => check.checked && !loaded).map(({ sample }) => sample);
  return openDialog('サンプルデータ', [
    h('div.sample-rows', {}, rows.map(({ node }) => node)), problem,
    h('div.sample-source', {}, credits(SAMPLES.filter(({ parts }) => !parts.length)), credits(SAMPLES.filter(({ parts }) => parts.length))),
  ], [CANCEL, ['読み込む', () => {
    if (chosen().length) return chosen();
    problem.textContent = 'データを選んでください。';
    return undefined;
  }, true]]);
}
