/**
 * 地面：3D の立体化と、点・線・面の計測・断面図に使う、高さの表面。
 *  種類が DEM のラスタを、すべてつなげて1枚の地面とみなす（集めるのは Project）。
 *  重なっている所では、rasters の前にあるもの（レイヤパネルで上のもの）を使う。
 *  値のない地点でも、値のあるセルから REACH 以内なら、その縁の値を使う（DEM の端や「値なし」との境目に、ちょうど接する線や面のため）。
 */
const PROBES = 32;                     // 2枚の重なり具合を見るときに調べる場所の数（縦・横それぞれ）
const REACH = 0.01;                    // m。座標の小数のけたをそろえたときのずれ（経緯度の小数7けたで約5mm）より、少し大きい値

export class Surface {
  constructor(rasters) { this.rasters = rasters; }

  get exists() { return this.rasters.length > 0; }

  /** 画面に出す文字 */
  get name() {
    const [first, ...others] = this.rasters;
    return first ? `${first.name}${others.length ? ` ほか${others.length}枚` : ''}` : 'なし';
  }

  /** 値のない地点を、REACH 以内にある、値のあるセルの中へ寄せた地点 [東, 北]（なければ null） */
  #inward(e, n) {
    for (const raster of this.rasters) {
      const place = raster.inward(e, n, REACH);
      if (place) return place;
    }
    return null;
  }

  /** その地点で使うラスタ（値のある一番前のもの。なければ undefined） */
  rasterAt(e, n) {
    const raster = this.rasters.find((one) => one.valueAt(e, n) !== null), place = raster ? null : this.#inward(e, n);
    return place ? this.rasterAt(...place) : raster;
  }

  /** その地点を含むセルの値（QGIS の「地物情報表示」と同じ値。なければ null） */
  valueAt(e, n) {
    for (const raster of this.rasters) {
      const z = raster.valueAt(e, n);
      if (z !== null) return z;
    }
    const place = this.#inward(e, n);
    return place && this.valueAt(...place);
  }

  /** なめらかに補間した高さ（なければ null） */
  heightAt(e, n) {
    for (const raster of this.rasters) {
      const z = raster.heightAt(e, n);
      if (z !== null) return z;
    }
    const place = this.#inward(e, n);
    return place && this.heightAt(...place);
  }

  /** 傾斜（度。なければ null）。値のない所の隣のセルでは、いつも null なので、寄せて見直すことはしない */
  slopeAt(e, n) { return this.rasters.find((raster) => raster.valueAt(e, n) !== null)?.slopeAt(e, n) ?? null; }
}

/** ラスタ raster の値のある所のうち、surface（ラスタか Surface）にも値のある割合 0〜1 */
export function shareOf(surface, raster) {
  const [west, south, east, north] = raster.extent;
  let own = 0, both = 0;
  for (let i = 0; i < PROBES * PROBES; i++) {
    const e = west + (east - west) * (i % PROBES + 0.5) / PROBES, n = south + (north - south) * (Math.floor(i / PROBES) + 0.5) / PROBES;
    if (raster.valueAt(e, n) === null) continue;
    own++;
    if (surface.valueAt(e, n) !== null) both++;
  }
  return own ? both / own : 0;
}
