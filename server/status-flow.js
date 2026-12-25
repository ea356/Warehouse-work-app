import { HISTORY_ACTION, recordHistory } from './history.js';
import { HttpError } from './http-error.js';
import { LIST_STATUS, ORDER_STATUS, ORDER_STATUS_LABELS, ORDER_STATUSES } from './statuses.js';

// 出荷データと作業リストのステータスは、連動して変わる。その決まりをこのファイルにまとめる
//
// 作業リストを進めると、リスト内の出荷データも進む(LIST_STEPS)
//   作業を開始  : 作業リスト 未着手→作業中、出荷データ 受注済→出荷作業中
//   配送中にする: 作業リスト 作業中→完了、  出荷データ 出荷作業中→配送中
// 出荷データ画面では、配送中→配送済だけ進められる。戻すのは1段階ずつ(checkOrderStatusChange)
// 出荷データを戻すと、作業リストも合わせて戻る(followOrderRevert)
//   出荷作業中→受注済  : 作業リストから外す。空になったリストは消す
//   配送中→出荷作業中  : 明細を未完了に戻し、作業リストを作業中に戻す
// CSVで「出荷作業中」のデータを取り込むと、作業中の作業リストに入る(orders.js の insertOrders)
export const LIST_STEPS = Object.freeze({
  start: Object.freeze({
    list: { from: LIST_STATUS.NOT_STARTED, to: LIST_STATUS.IN_PROGRESS },
    order: { from: ORDER_STATUS.ORDERED, to: ORDER_STATUS.PICKING },
  }),
  ship: Object.freeze({
    list: { from: LIST_STATUS.IN_PROGRESS, to: LIST_STATUS.COMPLETED },
    order: { from: ORDER_STATUS.PICKING, to: ORDER_STATUS.IN_TRANSIT },
  }),
});

export async function recordStatusChanges(client, actor, orderNumbers, from, to) {
  await recordHistory(client, actor, orderNumbers.map((orderNumber) => ({
    action: HISTORY_ACTION.ORDER_STATUS, target: orderNumber, changes: { status: [from, to] },
  })));
}

async function setListStatus(client, listId, status) {
  await client.query('UPDATE work_lists SET status = $2 WHERE id = $1', [listId, status]);
}

// 作業リストを1段階進め、リスト内の出荷データも進める。呼び出す前に、リストの状態を確かめておく
export async function advanceWorkList(client, actor, listId, { list, order }) {
  await setListStatus(client, listId, list.to);
  const { rows } = await client.query(
    `UPDATE orders SET status = $3, version = version + 1, updated_at = now()
     WHERE status = $2 AND id IN (SELECT order_id FROM work_list_items WHERE work_list_id = $1)
     RETURNING order_number`,
    [listId, order.from, order.to],
  );
  await recordStatusChanges(client, actor, rows.map((row) => row.order_number), order.from, order.to);
}

export function checkOrderStatusChange(from, to) {
  const step = ORDER_STATUSES.indexOf(to) - ORDER_STATUSES.indexOf(from);
  if (step === -1 || (step === 1 && to === ORDER_STATUS.DELIVERED)) return;
  throw new HttpError(409, step === 1
    ? `「${ORDER_STATUS_LABELS[ORDER_STATUS.IN_TRANSIT]}」までは、作業リストから進めてください。`
    : 'ステータスは1段階ずつしか戻せません。');
}

// 出荷データを status に戻したとき、作業リストを合わせる。配送済→配送中では、作業リストは変えない
export async function followOrderRevert(client, actor, order, status) {
  const { rows: [item] } = await client.query(
    'SELECT id, work_list_id FROM work_list_items WHERE order_id = $1', [order.id],
  );
  if (status === ORDER_STATUS.ORDERED && item) {
    await client.query('DELETE FROM work_list_items WHERE id = $1', [item.id]);
    await client.query(
      'DELETE FROM work_lists w WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM work_list_items WHERE work_list_id = w.id)',
      [item.work_list_id],
    );
  } else if (status === ORDER_STATUS.PICKING && item) {
    await client.query('UPDATE work_list_items SET completed_by = NULL, completed_at = NULL WHERE id = $1', [item.id]);
    await setListStatus(client, item.work_list_id, LIST_STATUS.IN_PROGRESS);
  } else if (status === ORDER_STATUS.PICKING) {
    // リストがなければ、その出荷日のリストを新しく作る
    await client.query(
      `WITH list AS (INSERT INTO work_lists (ship_date, status, created_by) VALUES ($1, $2, $3) RETURNING id)
       INSERT INTO work_list_items (work_list_id, order_id) SELECT id, $4 FROM list`,
      [order.ship_date, LIST_STATUS.IN_PROGRESS, actor.id, order.id],
    );
  }
}
