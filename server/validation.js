import { HttpError } from './http-error.js';

// 改行などの制御文字を含まない、1〜max文字の文字列か
export function isPlainText(value, max) {
  return typeof value === 'string' && value !== '' && value.length <= max && !/\p{Cc}/u.test(value);
}

export function isId(value) {
  return Number.isInteger(value) && value >= 1 && value <= 999_999_999;
}

export function parseId(text) {
  const id = /^[0-9]{1,9}$/.test(text) ? Number(text) : 0;
  if (!isId(id)) throw new HttpError(400, 'IDが正しくありません。');
  return id;
}

export function parsePage(text = '1') {
  const page = /^[0-9]{1,6}$/.test(text) ? Number(text) : 0;
  if (page < 1) throw new HttpError(400, 'ページの指定が正しくありません。');
  return page;
}
