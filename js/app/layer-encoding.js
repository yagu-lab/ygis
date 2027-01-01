/** 属性の文字コードを選び直す：元のファイルを読み直して、文字化けを直す。「レイヤプロパティ」の「ソース」と、属性テーブルの下の行から使う */
import { Problem } from '../core/problem.js';
import { DBF_ENCODINGS, ENCODINGS } from '../io/text.js';
import { renameValues } from '../layers/categories.js';
import { renameFields } from '../layers/vector-layer.js';

/** 選べる文字コード → [[名前（自動判別は ''）, 画面に出す名前]…]。CSV は、読み込むときに決めた文字コードを、いつも記録しているので、自動判別はない */
export const encodingChoices = ({ source }) => (source.table ? Object.entries(ENCODINGS) : [['', '自動判別'], ...DBF_ENCODINGS.map((id) => [id, ENCODINGS[id]])]);
/** いま選んであるもの */
export const chosenEncoding = ({ source }) => source.table?.encoding ?? source.encoding ?? '';
/** 選び直せない理由（できるなら空） */
export const encodingObstacle = ({ data }) => (data.dirty ? '保存していない編集があるので、選び直せません。' : data.decode ? '' : 'YGIS が、この文字コードで保存したファイルです。');

/** 元のファイルを、文字コード encoding（自動判別は ''）で読み直す。見た目の設定の中の、フィールドの名前と値も、新しい文字に合わせる */
export const setEncoding = (layer, encoding, { project, begin }) => begin('文字コードを変えられませんでした', async (progress) => {
  const { data } = layer, { fields: before, features } = data, { fields, rows, encoding: found, record } = await data.decode(encoding, progress);
  if (data.dirty || rows.length !== features.length) throw new Problem('読み込んだときと、行の数が合いません。ファイルを開き直してください。');
  const twins = project.layers.filter((each) => each.data === data && each.style), renamed = before.map(({ name }, k) => [name, fields[k]?.name ?? name]);
  for (const twin of twins) {
    const column = before.findIndex(({ name }) => name === twin.style.categoryField);
    Object.assign(twin.style, renameFields(twin.style, renamed), { categories: renameValues(twin.style.categories, features.map(({ values }, i) => [values[column], rows[i][column]])) });
  }
  features.forEach((feature, i) => { feature.values = rows[i]; });
  Object.assign(data, { fields, encoding: found, source: { ...data.source, ...record } });
  data.renew?.();                      // 表のレイヤには、編集の記録がない
  project.touch(data);
  twins.forEach((twin) => project.emit('style', twin));
  project.emit('dirty');
});
