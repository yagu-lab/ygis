/** 式（expression.js）を、レイヤの地物に当てはめる。フィールド計算と属性検索で使う */
import { compile } from './expression.js';
import { measureShape } from './measure.js';

/** 式を読む → 1つの地物の値を計算する関数 (地物, 番号（1から）)。$ の計測値は、使うときだけ測る。surface：標高のもと、span：測る間隔。読めない式では、理由を書いたエラーになる */
export function evaluator({ fields, geometry }, source, surface, span) {
  const run = compile(source, fields, geometry);
  return (feature, number) => {
    let result;
    return run(feature.values, number, () => (result ??= feature.shape && measureShape(geometry, feature.shape, surface, span)));
  };
}
