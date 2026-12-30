/**
 * 付属のサンプルデータ（どれも同じ場所）。works：もとになった著作物（出典）、title：出典の見出しに出す名前
 * parts：url のファイルと一緒に取り寄せる、同じ名前のファイルの拡張子（最後の .yml は、初めの見た目を決めるスタイルファイル）
 */
const DEM = '兵庫県50㎝メッシュ DEM（2021〜2022年度）、兵庫県', DSM = '兵庫県50㎝メッシュ DSM（2021〜2022年度）、兵庫県';

export const SAMPLES = [
  { kind: 'dem', url: './sample/sample_dem.tif', name: 'サンプルDEM（地盤標高）', about: '地面の標高。3D と計測の基準', works: [DEM] },
  { kind: 'dsm', url: './sample/sample_dsm.tif', name: 'サンプルDSM（表層標高）', about: '木や建物を含む、表面の標高', works: [DSM] },
  { kind: 'dcm', url: './sample/sample_dcm.tif', name: 'サンプルDCM（樹冠高）', about: '樹高の色分けと、3D の森', works: [DEM, DSM] },
  { kind: 'slope', url: './sample/sample_slope.tif', name: 'サンプルSLOPE（傾斜）', about: '傾斜区分図', works: [DEM] },
  { kind: 'forest', url: './sample/sample_forest-type.shp', name: 'サンプル林種区分図（樹種ポリゴン）', title: '林種区分図', icon: 'polygon', parts: ['shx', 'dbf', 'prj', 'cpg', 'yml'],
    about: '樹種ごとの色分けと、属性', works: ['兵庫県「樹種ポリゴン」、兵庫県'] },
].map((sample) => ({ title: sample.kind.toUpperCase(), icon: 'raster', parts: [], ...sample, credit: sample.works.map((work) => `${work}（改変して利用）`).join('／') }));      // credit：地図の右下に出す、1行の出典

export const sampleOf = (url) => SAMPLES.find((sample) => sample.url === url);
