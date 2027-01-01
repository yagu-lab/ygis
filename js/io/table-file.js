/** 座標のない表（CSV・TSV・テキスト・.dbf）を、属性だけの表として読む。テーブル結合の相手に使う（レイヤには加えない） */
import { Problem } from '../core/problem.js';
import { TableLayer } from '../layers/table-layer.js';
import { readTable } from './csv.js';
import { readDbf } from './dbf.js';
import { baseName, extension } from './open-files.js';

/** entry = { file, handle } → 表のレイヤ */
export async function readTableFile({ file, handle }, progress) {
  const buffer = await file.arrayBuffer(), isDbf = extension(file.name) === 'dbf', dbf = isDbf ? readDbf(buffer) : null;
  if (isDbf && !dbf) throw new Problem('属性テーブル（.dbf）として読み取れません。');
  const { fields, rows } = dbf ? { fields: dbf.fields, rows: dbf.records.filter((row) => row) } : await readTable(new Uint8Array(buffer), progress);
  if (!rows.length) throw new Problem('データの行がありません。');
  return new TableLayer(baseName(file.name), { fields, features: rows.map((values) => ({ values })), source: { files: [{ name: file.name, handle }] } });
}
