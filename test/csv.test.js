import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CsvError, parseCsv } from '../server/csv.js';

const read = (text, headers = ['a', 'b']) =>
  parseCsv(Buffer.from(text), headers).map(({ record }) => record);

test('BOM、CRLF、末尾の改行の有無に対応する', () => {
  const expected = [{ a: '1', b: '2' }];
  for (const text of ['a,b\n1,2\n', 'a,b\r\n1,2', '﻿a,b\r\n1,2\r\n', 'a,b\n\n1,2\n\n']) {
    assert.deepEqual(read(text), expected);
  }
});

test('引用符の中のカンマ、改行、引用符を読める', () => {
  assert.deepEqual(read('a,b\n"x,y","1\n""2"""\n'), [{ a: 'x,y', b: '1\n"2"' }]);
  assert.deepEqual(read('a,b\n"",\n'), [{ a: '', b: '' }]);
});

test('エラー表示用の行番号が、改行を含む値の後でも正しい', () => {
  const rows = parseCsv(Buffer.from('a,b\n"1\n2",3\n4,5\n'), ['a']);
  assert.deepEqual(rows.map(({ line }) => line), [2, 4]);
});

test('壊れたCSVはエラーにする', () => {
  for (const text of ['', 'a\n1\n', 'a,b,a\n1,2,3\n', 'a,b\n1\n', 'a,b\n1,2,3\n', 'a,b\n"1,2\n', 'a,b\n"1"x,2\n', 'a,b\n1"x,2\n']) {
    assert.throws(() => read(text), CsvError, JSON.stringify(text));
  }
  assert.throws(() => parseCsv(Buffer.from([0x61, 0x2c, 0x62, 0x0a, 0x8e, 0x52]), ['a', 'b']), /UTF-8/);
});
