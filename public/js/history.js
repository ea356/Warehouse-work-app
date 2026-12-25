import {
  api, element, formatDate, formatNumber, ORDER_STATUS_LABELS, ROLE_LABELS, runAction, showPager, startPage,
  USER_STATUS_LABELS,
} from './common.js';

// 変更履歴の操作名(DBに保存されている値)。サーバー側の server/history.js と同じ値にする
const HISTORY_ACTION = Object.freeze({
  ORDER_CREATE: 'order.create',
  ORDER_UPDATE: 'order.update',
  ORDER_DELETE: 'order.delete',
  ORDER_RESTORE: 'order.restore',
  ORDER_IMPORT: 'order.import',
  ORDER_STATUS: 'order.status',
  USER_UPDATE: 'user.update',
  WORKLIST_CREATE: 'worklist.create',
  WORKLIST_DELETE: 'worklist.delete',
  WORKLIST_COMPLETE: 'worklist.complete',
  WORKLIST_UNDO: 'worklist.undo',
});
const ACTION_LABELS = {
  [HISTORY_ACTION.ORDER_CREATE]: '登録',
  [HISTORY_ACTION.ORDER_UPDATE]: '修正',
  [HISTORY_ACTION.ORDER_DELETE]: '削除',
  [HISTORY_ACTION.ORDER_RESTORE]: '復元',
  [HISTORY_ACTION.ORDER_IMPORT]: 'CSV取込',
  [HISTORY_ACTION.ORDER_STATUS]: 'ステータス変更',
  [HISTORY_ACTION.USER_UPDATE]: 'アカウント変更',
  [HISTORY_ACTION.WORKLIST_CREATE]: '作業リスト作成',
  [HISTORY_ACTION.WORKLIST_DELETE]: '作業リスト削除',
  [HISTORY_ACTION.WORKLIST_COMPLETE]: '照合して完了',
  [HISTORY_ACTION.WORKLIST_UNDO]: '完了の取消',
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
  if (field === 'status') return (action === HISTORY_ACTION.USER_UPDATE ? USER_STATUS_LABELS : ORDER_STATUS_LABELS)[value] ?? value;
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
    element('td', { text: ACTION_LABELS[entry.action] ?? entry.action }),
    element('td', { text: entry.target }),
    element('td', { text: describe(entry), className: 'wrap' }),
  ])));
  showPager(result, (target) => runAction([], () => load(target)));
}

if (await startPage({ adminOnly: true })) await runAction([], () => load(1));
