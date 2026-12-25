import { HttpError } from './http-error.js';
import { orderStatusFromLabel } from './statuses.js';
import { isPlainText } from './validation.js';

export const ORDER_HEADERS = [
  '注文番号', '出荷日', '顧客名', '製品番号', '製品名', '注文数',
  '納品先　都道府県', '納品ステータス', '販売単価', '販売金額',
];

const PREFECTURES = new Set((
  '北海道 青森県 岩手県 宮城県 秋田県 山形県 福島県 茨城県 栃木県 群馬県 埼玉県 千葉県 ' +
  '東京都 神奈川県 新潟県 富山県 石川県 福井県 山梨県 長野県 岐阜県 静岡県 愛知県 三重県 ' +
  '滋賀県 京都府 大阪府 兵庫県 奈良県 和歌山県 鳥取県 島根県 岡山県 広島県 山口県 ' +
  '徳島県 香川県 愛媛県 高知県 福岡県 佐賀県 長崎県 熊本県 大分県 宮崎県 鹿児島県 沖縄県'
).split(' '));

// 桁数を制限し、DBの整数の上限を超えないようにする
const MAX_INTEGER = 9_999_999;
export function parseInteger(text) {
  return /^(0|[1-9][0-9]{0,6})$/.test(text) ? Number(text) : null;
}

// 2026/02/30 のような存在しない日付は null にする
export function parseDate(text) {
  const match = /^([0-9]{4})\/([0-9]{2})\/([0-9]{2})$/.exec(text);
  if (!match) return null;
  const iso = `${match[1]}-${match[2]}-${match[3]}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}

// 画面とAPIでは YYYY-MM-DD 形式を使う
export function parseIsoDate(value) {
  return typeof value === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)
    ? parseDate(value.replaceAll('-', '/')) : null;
}

export function requireShipDate(value) {
  const shipDate = parseIsoDate(value);
  if (!shipDate) throw new HttpError(400, '出荷日は正しい日付を入力してください。');
  return shipDate;
}

// 個別の登録と修正の入力を検査する。製品番号の有無はDBで確認する
export function checkOrderInput(input) {
  const customerName = typeof input?.customerName === 'string' ? input.customerName.trim() : '';
  const { productCode, quantity, prefecture } = input ?? {};
  const shipDate = requireShipDate(input?.shipDate);
  if (!isPlainText(customerName, 100)) throw new HttpError(400, '顧客名は1〜100文字で入力してください。');
  if (!isPlainText(productCode, 10)) throw new HttpError(400, '製品を選択してください。');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_INTEGER) {
    throw new HttpError(400, '注文数は1以上の整数で入力してください。');
  }
  if (!PREFECTURES.has(prefecture)) throw new HttpError(400, '都道府県が正しくありません。');
  return { shipDate, customerName, productCode, quantity, prefecture };
}

// CSVの1行を検査する。products は製品番号をキーにしたMap
export function checkOrderRecord(record, products) {
  const errors = [];
  const orderNumber = record['注文番号'];
  const shipDate = parseDate(record['出荷日']);
  const product = products.get(record['製品番号']);
  const quantity = parseInteger(record['注文数']);
  const unitPrice = parseInteger(record['販売単価']);
  const prefecture = record['納品先　都道府県'];
  const status = orderStatusFromLabel(record['納品ステータス']);

  if (orderNumber !== '' && !/^ORD-[0-9]{6}$/.test(orderNumber)) errors.push('注文番号は ORD-000001 の形式で入力してください');
  if (!shipDate) errors.push('出荷日は正しい日付を YYYY/MM/DD 形式で入力してください');
  if (!isPlainText(record['顧客名'], 100)) errors.push('顧客名は1〜100文字で入力してください');
  if (!product) errors.push('製品番号が製品マスタにありません');
  else if (record['製品名'] !== product.name) errors.push('製品名が製品マスタと一致しません');
  if (!quantity) errors.push('注文数は1以上の整数で入力してください');
  if (!PREFECTURES.has(prefecture)) errors.push('都道府県が正しくありません');
  if (!status) errors.push('納品ステータスが正しくありません');
  if (unitPrice === null) errors.push('販売単価は0以上の整数で入力してください');
  if (quantity && unitPrice !== null && record['販売金額'] !== String(quantity * unitPrice)) {
    errors.push('販売金額が「注文数 × 販売単価」と一致しません');
  }

  if (errors.length > 0) return { errors, order: null };
  return {
    errors,
    order: {
      orderNumber: orderNumber || null,
      shipDate,
      customerName: record['顧客名'],
      productCode: record['製品番号'],
      productName: product.name,
      quantity,
      prefecture,
      status,
      unitPrice,
    },
  };
}
