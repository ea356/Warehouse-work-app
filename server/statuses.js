// 状態と権限の値。DBには英語の値を保存し、画面やメッセージでは日本語の表示名を使う。
// 値を変えるときは、db/schema.sql の CHECK 制約と public/js/common.js も合わせて変える

// 出荷データのステータス(並び順 = 進む順番)
export const ORDER_STATUS = Object.freeze({
  ORDERED: 'ordered', // 受注済
  PICKING: 'picking', // 出荷作業中(作業リストで棚から取り出している)
  IN_TRANSIT: 'in_transit', // 配送中
  DELIVERED: 'delivered', // 配送済
});
export const ORDER_STATUSES = Object.freeze(Object.values(ORDER_STATUS));
export const ORDER_STATUS_LABELS = Object.freeze({
  [ORDER_STATUS.ORDERED]: '受注済',
  [ORDER_STATUS.PICKING]: '出荷作業中',
  [ORDER_STATUS.IN_TRANSIT]: '配送中',
  [ORDER_STATUS.DELIVERED]: '配送済',
});

// CSVの「納品ステータス」は日本語の表示名で書かれているので、値に置き換える。該当しなければ null
export function orderStatusFromLabel(label) {
  return ORDER_STATUSES.find((status) => ORDER_STATUS_LABELS[status] === label) ?? null;
}

// まだ倉庫を出ていない / 倉庫を出た
export const UNSHIPPED_STATUSES = Object.freeze([ORDER_STATUS.ORDERED, ORDER_STATUS.PICKING]);
export const SHIPPED_STATUSES = Object.freeze([ORDER_STATUS.IN_TRANSIT, ORDER_STATUS.DELIVERED]);

// 修正・削除や、作業リストへの追加ができるのは「受注済」だけ
export const EDITABLE_ORDER_STATUS = ORDER_STATUS.ORDERED;

// 作業リストの状態
export const LIST_STATUS = Object.freeze({
  NOT_STARTED: 'not_started', // 未着手
  IN_PROGRESS: 'in_progress', // 作業中
  COMPLETED: 'completed', // 完了
});

// アカウントの状態と権限
export const USER_STATUS = Object.freeze({
  PENDING: 'pending', // 承認待ち
  ACTIVE: 'active', // 利用中
  SUSPENDED: 'suspended', // 停止中
});
export const ROLE = Object.freeze({
  ADMIN: 'admin', // 管理者
  WORKER: 'worker', // 作業者
});
