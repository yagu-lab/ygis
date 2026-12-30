/** 名前から分からないラスタの種類（js/layers/dem-layer.js の RASTER_KINDS）の見当をつける。決めた種類は、あとで変えられる */
const PROBES = 40;                     // 見比べる場所の数（縦・横それぞれ）
const LEAST = 50;                      // これより少ない場所でしか比べられないときは、判断しない
const TALLEST = 90;                    // 日本で一番高い木より少し高い値 m
const LOWEST = -500, HIGHEST = 4000;   // 日本の標高としてありえる範囲 m（海の底や、深い採掘場も含む）

/** 値の範囲と、いまの地面の高さとの差から決める。手がかりがなければ 'dem' とみなす */
export function kindByValues(layer, project) {
  const [west, south, east, north] = layer.extent, { min, max } = layer.stats, own = [], over = [];
  if (min < LOWEST || max > HIGHEST) return 'other';
  if (!project.hasDem) return 'dem';
  for (let i = 0; i < PROBES; i++) {
    for (let j = 0; j < PROBES; j++) {
      const e = west + (east - west) * (i + 0.5) / PROBES, n = south + (north - south) * (j + 0.5) / PROBES;
      const value = layer.valueAt(e, n), ground = project.heightAt(e, n);
      if (value === null || ground === null) continue;
      own.push(value);
      over.push(value - ground);
    }
  }
  if (own.length < LEAST) return 'dem';
  const share = (list, test) => list.filter(test).length / list.length, isTree = (z) => z > -2 && z < TALLEST;
  if (share(over, (d) => Math.abs(d) < 0.5) > 0.9) return 'dem';                                                            // 同じ地面のデータ
  if (share(over, isTree) > 0.95 && share(over, (d) => d > 1) > 0.1 && share(own, isTree) < 0.95) return 'dsm';             // 地面より少し高い
  if (share(own, isTree) > 0.99 && share(over, (d) => d < -TALLEST) > 0.5) return 'dcm';                                    // 地面よりずっと低い、木の高さほどの値
  return share(over, (d) => Math.abs(d) < TALLEST) > 0.5 ? 'dem' : 'other';                                                 // 地面の高さと、かけ離れた値
}
