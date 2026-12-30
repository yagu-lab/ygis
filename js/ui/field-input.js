/** 属性の値の入力欄：フィールドの型（テキスト・数値・日付・ブール値）に合わせて作り、入れられる値かを確かめる */
import { TEXT_BYTES } from '../io/dbf.js';
import { encodeText } from '../io/text.js';
import { isNumeric } from '../layers/vector-layer.js';
import { option } from './dialog.js';
import { h } from './dom.js';

/** 新しいフィールドで選べる型 → .dbf の型と、長さ・小数のけた数の初めの値。lengths・places：長さと小数のけた数を選べる範囲（ないものは、決まった値だけ） */
export const FIELD_TYPES = {
  text: { label: 'テキスト', field: { type: 'C', length: 10, decimals: 0 }, lengths: [1, TEXT_BYTES] },
  integer: { label: '整数', field: { type: 'N', length: 10, decimals: 0 }, lengths: [1, 18] },
  real: { label: '小数', field: { type: 'N', length: 10, decimals: 3 }, lengths: [3, 20], places: [1, 15] },
  date: { label: '日付', field: { type: 'D', length: 8, decimals: 0 } },
  bool: { label: 'ブール値', field: { type: 'L', length: 1, decimals: 0 } },
};

const LIMIT = 1e15;                    // これより大きな数は、けたが足りず正しく入らない

/** 表に出す文字 */
export const showValue = (value) => (value === null || value === undefined ? '' : value === true ? 'はい' : value === false ? 'いいえ' : String(value));

/** 入力欄を作る → { node, read() → { value } か { problem（入れられない理由） } } */
export function fieldInput(field, value) {
  if (field.type === 'L') {
    const node = h('select', {}, option('', '（空欄）'), option('T', 'はい'), option('F', 'いいえ'));
    node.value = value === true ? 'T' : value === false ? 'F' : '';
    return { node, read: () => ({ value: node.value ? node.value === 'T' : null }) };
  }
  if (field.type === 'D') {
    const node = h('input', { type: 'date', value: value ?? '' });
    return { node, read: () => (node.validity.badInput ? { problem: '日付を、年・月・日まで入れてください。' } : { value: node.value || null }) };
  }
  const node = h('input', { type: 'text', value: value ?? '', autocomplete: 'off', spellcheck: false, inputMode: isNumeric(field) ? 'decimal' : 'text' });
  return { node, read: () => (isNumeric(field) ? readNumber(node.value, field) : readText(node.value)) };
}

/** 整数だけを入れられるフィールドか */
const isWhole = ({ type, length, decimals }) => type === 'I' || (length > 0 && !decimals && type !== 'B' && type !== 'O');

/** ほかのレイヤや計算から来た値を、フィールドの型に合わせる（数は、小数のけた数にそろえる）。合わない値は空（null）にする */
export function fitValue(value, field) {
  const { type, decimals } = field;
  if (value === null || value === undefined || value === '') return null;
  if (isNumeric(field)) {
    const number = typeof value === 'boolean' ? NaN : Number(value);
    if (!(Math.abs(number) < LIMIT)) return null;
    return isWhole(field) ? Math.round(number) : decimals ? Number(number.toFixed(decimals)) : number;
  }
  if (type === 'L') return typeof value === 'boolean' ? value : null;
  if (type === 'D') return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
  const text = typeof value === 'number' ? String(+value.toPrecision(12)) : showValue(value);
  return encodeText(text, 'utf-8').length > TEXT_BYTES ? null : text;
}

function readText(text) {
  if (!text) return { value: null };
  return encodeText(text, 'utf-8').length > TEXT_BYTES ? { problem: `長すぎます（半角${TEXT_BYTES}文字・漢字${Math.floor(TEXT_BYTES / 3)}文字まで）。` } : { value: text };
}

function readNumber(text, field) {
  const plain = text.normalize('NFKC').replace(/[,\s]/g, '');           // 全角の数字や、けた区切りも受け付ける
  if (!plain) return { value: null };
  const value = Number(plain);
  if (!Number.isFinite(value)) return { problem: '数字を入れてください。' };
  if (isWhole(field) && !Number.isInteger(value)) return { problem: '整数を入れてください。' };
  if (Math.abs(value) >= LIMIT) return { problem: 'けた数が多すぎます。' };
  return { value: field.decimals ? Number(value.toFixed(field.decimals)) : value };         // .dbf に書ける小数のけた数にそろえる
}
