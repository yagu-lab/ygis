/**
 * 画面の部品を作る小さな関数。
 *  h('button.primary', { title: '説明', onclick: fn }, '文字', 子要素…)
 */
export function h(selector, props = {}, ...children) {
  const [tag, ...classes] = selector.split('.');
  const el = document.createElement(tag);
  if (classes.length) el.className = classes.join(' ');
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === 'html') el.innerHTML = value;
    else if (key === 'style') el.style.cssText = value;
    else if (key in el && key !== 'list') el[key] = value;       // list（入力候補）は読み取り専用なので、属性で書く
    else el.setAttribute(key, value);
  }
  el.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
  return el;
}

export const $ = (id) => document.getElementById(id);
