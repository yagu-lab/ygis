/** 文字だけで書かれた属性（CSV と KML）を、フィールドにする：名前の重なりを除き、数だけが入っている列は、数値の型にする */

const NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?(e[+-]\d+)?$/i;             // 「007」のような番号や「1E5」のような記号は、数とみなさない
const GROUPED = /^-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/;               // 「1,234.5」
const MOST_DIGITS = 15;                                            // これより長い番号は、けたが足りず正しく持てないので、文字のままにする
const WHOLE_LENGTH = 10;                                           // 整数のフィールドの長さ（これより長い値があれば、それに合わせる）

/** 列の名前を整える：空欄は「field_番号」、同じ名前の2つ目からは「名前_2」 */
export function uniqueNames(names) {
  const used = new Set();
  return names.map((given, i) => {
    const name = given || `field_${i + 1}`;
    let own = name;
    for (let k = 2; used.has(own); k++) own = `${name}_${k}`;
    used.add(own);
    return own;
  });
}

/** 1つの列。see で値をひととおり見てから、field（フィールド）と valueOf（値）を使う */
export class Column {
  isEmpty = true;
  #isNumber;
  #isWhole = true;
  #length = WHOLE_LENGTH;

  /** isText：数だけが入っていても、文字のままにするか */
  constructor(name, isText = false) {
    this.name = name;
    this.#isNumber = !isText;
  }

  see(text) {
    if (!text) return;
    this.isEmpty = false;
    if (!this.#isNumber) return;
    const isPlain = NUMBER.test(text);
    this.#isNumber = (isPlain || GROUPED.test(text)) && text.replace(/e.*/i, '').replace(/\D/g, '').length <= MOST_DIGITS;
    if (/[.e]/i.test(text)) this.#isWhole = false;
    this.#length = Math.max(this.#length, text.length);
  }

  get #isNumeric() { return this.#isNumber && !this.isEmpty; }

  get field() {
    const { name } = this;
    if (!this.#isNumeric) return { name, type: 'C', length: 0, decimals: 0 };
    return { name, type: 'N', length: this.#isWhole ? this.#length : 0, decimals: 0 };
  }

  /** 文字 → フィールドの型に合わせた値（空欄は null） */
  valueOf(text) {
    if (!text) return null;
    return this.#isNumeric ? Number(text.replaceAll(',', '')) : text;
  }
}
