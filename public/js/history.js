import {
  api, element, formatDate, formatNumber, ORDER_STATUS_LABELS, ROLE_LABELS, runAction, showPager, startPage,
  USER_STATUS_LABELS,
} from './common.js';

const ACTIONS = {
  'order.create': '登録', 'order.update': '修正', 'order.delete': '削除', 'order.restore': '復元',
  'order.import': 'CSV取込', 'order.status': 'ステータス変更', 'user.update': 'アカウント変更',
  'worklist.create': '作業リスト作成', 'worklist.delete': '作業リスト削除', 'worklist.complete': '照合して完了',
  'worklist.undo': '完了の取消',
};
const FIELDS = {
  shipDate: '出荷日', customerName: '顧客名', productCode: '製品番号', productName: '製品名', quantity: '注文数',
  prefecture: '納品先', status: 'ステータス', unitPrice: '単価', amount: '金額', role: '権限', count: '件数',
};

// ステータスは、アカウントの変更ならアカウントの状態、それ以外は出荷データのステータスとして表示する
function format(action, field, value) {
  if (field === 'shipDate') return formatDate(value);
  if (typeof value === 'number') return formatNumber(value);
  if (field === 'role') return ROLE_LABELS[value] ?? value;
  if (field === 'status') return (action === 'user.update' ? USER_STATUS_LABELS : ORDER_STATUS_LABELS)[value] ?? value;
  return value;
}

function describe({ action, changes }) {
  return Object.entries(FIELDS).filter(([field]) => changes[field]).map(([field, label]) => {
    const [before, after] = changes[field].map((value) => (value === null ? null : format(action, field, value)));
    return before === null ? `${label}: ${after}` : `${label}: ${before} → ${after}`;
  }).join('、');
}

async function load(page) {
  const result = await api('GET', `/history?page=${page}`);
  document.querySelector('tbody').replaceChildren(...result.history.map((entry) => element('tr', {}, [
    element('td', { text: new Date(entry.createdAt).toLocaleString('ja-JP') }),
    element('td', { text: entry.userName }),
    element('td', { text: ACTIONS[entry.action] ?? entry.action }),
    element('td', { text: entry.target }),
    element('td', { text: describe(entry), className: 'wrap' }),
  ])));
  showPager(result, (target) => runAction([], () => load(target)));
}

if (await startPage({ adminOnly: true })) await runAction([], () => load(1));
