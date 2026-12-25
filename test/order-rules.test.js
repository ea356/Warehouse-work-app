import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkOrderRecord, parseDate } from '../server/order-rules.js';

const products = new Map([['P001', { name: 'ペン' }]]);
const valid = {
  注文番号: 'ORD-000001', 出荷日: '2026/12/02', 顧客名: 'テスト商店', 製品番号: 'P001', 製品名: 'ペン',
  注文数: '10', '納品先　都道府県': '埼玉県', 納品ステータス: '受注済', 販売単価: '120', 販売金額: '1200',
};

test('正しい行を受け付け、注文番号の空欄も許す', () => {
  assert.deepEqual(checkOrderRecord(valid, products).errors, []);
  assert.equal(checkOrderRecord(valid, products).order.status, 'ordered', '納品ステータスは英語の値にする');
  assert.equal(checkOrderRecord({ ...valid, 注文番号: '' }, products).order.orderNumber, null);
});

test('項目ごとの誤りを検出する', () => {
  const invalid = {
    注文番号: '1', 出荷日: '2026/02/30', 顧客名: '', 製品番号: 'P999', 製品名: '別の製品', 注文数: '0',
    '納品先　都道府県': '埼玉', 納品ステータス: '出荷済', 販売単価: '-1', 販売金額: '1',
  };
  for (const [name, value] of Object.entries(invalid)) {
    const { errors, order } = checkOrderRecord({ ...valid, [name]: value }, products);
    assert.equal(errors.length, 1, name);
    assert.equal(order, null);
  }
});

test('存在しない日付を受け付けない', () => {
  assert.equal(parseDate('2028/02/29'), '2028-02-29');
  for (const text of ['2026/02/29', '2026/13/01', '2026/1/1', '2026-01-01', '']) assert.equal(parseDate(text), null);
});
