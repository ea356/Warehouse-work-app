import {
  api, ApiError, element, formatDate, formatNumber, ORDER_STATUS, ORDER_STATUS_LABELS, ORDER_STATUSES, runAction,
  showMessage, showPager, startPage,
} from './common.js';

const PREFECTURES = (
  '北海道 青森県 岩手県 宮城県 秋田県 山形県 福島県 茨城県 栃木県 群馬県 埼玉県 千葉県 ' +
  '東京都 神奈川県 新潟県 富山県 石川県 福井県 山梨県 長野県 岐阜県 静岡県 愛知県 三重県 ' +
  '滋賀県 京都府 大阪府 兵庫県 奈良県 和歌山県 鳥取県 島根県 岡山県 広島県 山口県 ' +
  '徳島県 香川県 愛媛県 高知県 福岡県 佐賀県 長崎県 熊本県 大分県 宮崎県 鹿児島県 沖縄県'
).split(' ');

const $ = (selector) => document.querySelector(selector);
const tbody = $('tbody');
const filter = $('#filter');
const orderDialog = $('#order-dialog');
const bulkDialog = $('#bulk-dialog');
const orderForm = orderDialog.querySelector('form');
const bulkForm = bulkDialog.querySelector('form');

let query = {};
let page = 1;
let orders = [];
let editing = null;
const selected = new Map(); // id → version

// 修正・削除できるのは、作業リストに入っていない「受注済」だけ(サーバーでも確認する)
const isEditable = (order) => order.status === ORDER_STATUS.ORDERED && !order.inWorkList;
const pageButtons = () => document.querySelectorAll('#content button:not(dialog button)');
const selectedItems = () => [...selected].map(([id, version]) => ({ id, version }));

function showSelection() {
  const showingDeleted = query.deleted === 'true';
  const none = selected.size === 0;
  $('#selected').textContent = `${selected.size}件を選択中`;
  $('#bulk-edit').hidden = showingDeleted;
  $('#bulk-delete').hidden = showingDeleted;
  $('#bulk-restore').hidden = !showingDeleted;
  for (const id of ['#bulk-edit', '#bulk-delete', '#bulk-restore']) $(id).disabled = none;
  const editable = orders.filter(isEditable);
  $('#select-all').checked = editable.length > 0 && editable.every(({ id }) => selected.has(id));
  $('#select-all').disabled = editable.length === 0;
}

function statusButton(order, status, text, className, message) {
  const button = element('button', { text, type: 'button', className, ariaLabel: `${order.orderNumber}: ${text}` });
  button.addEventListener('click', () => {
    if (!window.confirm(message)) return;
    runAction(pageButtons(), async () => {
      await api('POST', `/orders/${order.id}/status`, { status, version: order.version });
      await reload(`${order.orderNumber}を「${ORDER_STATUS_LABELS[status]}」にしました。`);
    });
  });
  return button;
}

function createRow(order) {
  const checkbox = element('input', {
    type: 'checkbox', checked: selected.has(order.id), disabled: !isEditable(order), ariaLabel: `${order.orderNumber}を選択`,
  });
  checkbox.addEventListener('change', () => {
    if (checkbox.checked) selected.set(order.id, order.version);
    else selected.delete(order.id);
    showSelection();
  });

  const actions = [];
  const deletedView = query.deleted === 'true';
  if (!deletedView && order.status === ORDER_STATUS.IN_TRANSIT) {
    const label = ORDER_STATUS_LABELS[ORDER_STATUS.DELIVERED];
    actions.push(statusButton(order, ORDER_STATUS.DELIVERED, `${label}にする`, 'secondary', `${order.orderNumber}を「${label}」にします。`));
  }
  if (!deletedView && order.status !== ORDER_STATUS.ORDERED) {
    const previous = ORDER_STATUSES[ORDER_STATUSES.indexOf(order.status) - 1];
    const label = ORDER_STATUS_LABELS[previous];
    const effect = {
      [ORDER_STATUS.ORDERED]: '作業リストから外れ、修正や削除ができるようになります。',
      [ORDER_STATUS.PICKING]: '作業リストの明細が未完了に戻ります。',
      [ORDER_STATUS.IN_TRANSIT]: '',
    }[previous];
    actions.push(statusButton(order, previous, `${label}に戻す`, 'link-button', `${order.orderNumber}を「${label}」に戻します。${effect}`));
  }
  if (!deletedView && order.status === ORDER_STATUS.ORDERED && order.inWorkList) {
    actions.push(element('span', { text: '作業リストに登録中', className: 'hint' }));
  } else if (!deletedView && isEditable(order)) {
    const edit = element('button', { text: '修正', type: 'button', className: 'secondary', ariaLabel: `${order.orderNumber}を修正` });
    edit.addEventListener('click', () => openOrderDialog(order));
    const remove = element('button', { text: '削除', type: 'button', className: 'danger', ariaLabel: `${order.orderNumber}を削除` });
    remove.addEventListener('click', () => {
      if (!window.confirm(`${order.orderNumber}(${order.customerName})を削除します。`)) return;
      runAction(pageButtons(), async () => {
        await api('DELETE', `/orders/${order.id}?version=${order.version}`);
        await reload(`${order.orderNumber}を削除しました。「表示」を「削除済み」にすると、元に戻せます。`);
      });
    });
    actions.push(edit, remove);
  }
  return element('tr', {}, [
    element('td', {}, [element('label', { className: 'check' }, [checkbox])]),
    element('td', { text: order.orderNumber }),
    element('td', { text: ORDER_STATUS_LABELS[order.status] }),
    element('td', { text: formatDate(order.shipDate) }),
    element('td', { text: order.customerName }),
    element('td', { text: `${order.productCode} ${order.productName}` }),
    element('td', { text: formatNumber(order.quantity), className: 'number' }),
    element('td', { text: order.prefecture }),
    element('td', { text: formatNumber(order.unitPrice), className: 'number' }),
    element('td', { text: formatNumber(order.amount), className: 'number' }),
    element('td', { className: 'actions' }, [element('div', {}, actions)]),
  ]);
}

async function load() {
  let result = await api('GET', `/orders?${new URLSearchParams({ ...query, page })}`);
  // 最後のページのデータがなくなったら、前のページへ戻る
  if (result.orders.length === 0 && page > 1) {
    page = Math.max(1, Math.ceil(result.total / result.pageSize));
    result = await api('GET', `/orders?${new URLSearchParams({ ...query, page })}`);
  }
  orders = result.orders;
  tbody.replaceChildren(...(orders.length > 0 ? orders.map(createRow)
    : [element('tr', {}, [element('td', { text: '該当するデータはありません。', colSpan: 11 })])]));
  showSelection();
  showPager(result, (target) => runAction([], async () => {
    page = target;
    await load();
  }));
}

async function reload(message) {
  selected.clear();
  await load();
  showMessage(message, 'success');
}

function openDialog(dialog) {
  dialog.querySelector('.message').hidden = true;
  dialog.showModal();
}

function openOrderDialog(order) {
  editing = order;
  $('#order-title').textContent = order ? `${order.orderNumber}を修正` : '出荷データの登録';
  orderForm.reset();
  for (const name of ['shipDate', 'customerName', 'productCode', 'quantity', 'prefecture']) {
    orderForm.elements[name].value = order?.[name] ?? '';
  }
  openDialog(orderDialog);
}

// 入力画面の中にエラーを表示し、入力内容を残す
function handleDialog(dialog, save) {
  const form = dialog.querySelector('form');
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]');
    const error = form.querySelector('.message');
    error.hidden = true;
    submit.disabled = true;
    try {
      const message = await save(Object.fromEntries(new FormData(form)));
      dialog.close();
      await runAction([], () => reload(message));
    } catch (failure) {
      if (failure.status === 401) location.replace('/login.html');
      error.textContent = failure instanceof ApiError ? failure.message : '画面の処理でエラーが発生しました。';
      error.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });
}

handleDialog(orderDialog, async (values) => {
  const input = { ...values, quantity: Number(values.quantity) };
  const { order } = editing
    ? await api('PATCH', `/orders/${editing.id}`, { ...input, version: editing.version })
    : await api('POST', '/orders', input);
  return `${order.orderNumber}を${editing ? '修正' : '登録'}しました。`;
});

handleDialog(bulkDialog, async ({ shipDate }) => {
  const { count } = await api('POST', '/orders/bulk-update', { items: selectedItems(), shipDate });
  return `${count}件の出荷日を${formatDate(shipDate)}に変更しました。`;
});

$('#create').addEventListener('click', () => openOrderDialog(null));
$('#bulk-edit').addEventListener('click', () => {
  bulkForm.reset();
  $('#bulk-title').textContent = `${selected.size}件の出荷日を変更`;
  openDialog(bulkDialog);
});
$('#bulk-delete').addEventListener('click', () => {
  if (!window.confirm(`選択した${selected.size}件を削除します。`)) return;
  runAction(pageButtons(), async () => {
    const { count } = await api('POST', '/orders/bulk-delete', { items: selectedItems() });
    await reload(`${count}件を削除しました。「表示」を「削除済み」にすると、元に戻せます。`);
  }).then(showSelection);
});
$('#bulk-restore').addEventListener('click', () => {
  runAction(pageButtons(), async () => {
    const { count } = await api('POST', '/orders/bulk-restore', { items: selectedItems() });
    await reload(`${count}件を元に戻しました。`);
  }).then(showSelection);
});
$('#select-all').addEventListener('change', (event) => {
  for (const order of orders.filter(isEditable)) {
    if (event.target.checked) selected.set(order.id, order.version);
    else selected.delete(order.id);
  }
  tbody.replaceChildren(...orders.map(createRow));
  showSelection();
});
filter.addEventListener('submit', (event) => {
  event.preventDefault();
  runAction([filter.querySelector('button')], async () => {
    query = Object.fromEntries([...new FormData(filter)].filter(([, value]) => value !== ''));
    page = 1;
    selected.clear();
    await load();
  });
});

filter.elements.status.append(...ORDER_STATUSES.map((status) => element('option', { value: status, text: ORDER_STATUS_LABELS[status] })));

if (await startPage({ adminOnly: true })) {
  await runAction([], async () => {
    const { products } = await api('GET', '/products');
    const placeholder = () => element('option', { text: '選択してください', value: '' });
    orderForm.elements.productCode.replaceChildren(placeholder(), ...products.map((product) =>
      element('option', { value: product.productCode, text: `${product.productCode} ${product.name}(${formatNumber(product.unitPrice)}円)` })));
    orderForm.elements.prefecture.replaceChildren(placeholder(), ...PREFECTURES.map((text) => element('option', { text, value: text })));
    await load();
  });
}
