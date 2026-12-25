import {
  api, ApiError, element, formatDay, formatNumber, LIST_STATUS, LIST_STATUS_LABELS, ORDER_STATUS_LABELS, ROLE,
  runAction, showMessage, startPage,
} from './common.js';

const $ = (selector) => document.querySelector(selector);
const id = new URLSearchParams(location.search).get('id');
let user;
let list;

const GUIDES = {
  [LIST_STATUS.NOT_STARTED]: '「作業を開始」を押すと、この作業リストのデータが「出荷作業中」になります。',
  [LIST_STATUS.IN_PROGRESS]: '棚から製品を取り出したら、製品番号と数量を入力して「照合して完了」を押してください。',
  [LIST_STATUS.COMPLETED]: 'この作業リストの出荷作業は完了しています。',
};

function itemForm(item) {
  const form = element('form', { noValidate: true });
  const productId = `code-${item.id}`;
  const quantityId = `quantity-${item.id}`;
  const error = element('p', { className: 'error', role: 'alert' });
  form.append(
    element('div', {}, [
      element('label', { text: '製品番号', htmlFor: productId }),
      element('input', { id: productId, name: 'productCode', autocomplete: 'off', autocapitalize: 'characters', spellcheck: false, maxLength: 10 }),
    ]),
    element('div', {}, [
      element('label', { text: '数量', htmlFor: quantityId }),
      element('input', { id: quantityId, name: 'quantity', type: 'number', inputMode: 'numeric', min: 1, step: 1 }),
    ]),
    element('button', { text: '照合して完了' }),
    error,
  );
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button');
    const values = Object.fromEntries(new FormData(form));
    error.textContent = '';
    button.disabled = true;
    try {
      await api('POST', `/work-lists/${id}/items/${item.id}/complete`, {
        productCode: values.productCode, quantity: values.quantity === '' ? null : Number(values.quantity),
      });
      await load();
      // 次の未完了の明細へ移る
      document.querySelector('.item:not(.done) input')?.focus();
    } catch (failure) {
      if (failure.status === 401) location.replace('/login.html');
      error.textContent = failure instanceof ApiError ? failure.message : '画面の処理でエラーが発生しました。';
      form.elements[failure.message?.includes('数量') ? 'quantity' : 'productCode'].select();
    } finally {
      button.disabled = false;
    }
  });
  return form;
}

function doneLabel(item) {
  const time = new Date(item.completedAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
  const label = element('div', { className: 'done-label' }, [
    element('span', { text: '✓ 完了' }),
    element('span', { className: 'meta', text: `${item.completedBy ?? ''} ${time}` }),
  ]);
  if (list.status === LIST_STATUS.IN_PROGRESS) {
    const undo = element('button', { text: '取り消す', type: 'button', className: 'secondary', ariaLabel: `${item.orderNumber}の完了を取り消す` });
    undo.addEventListener('click', () => {
      if (!window.confirm(`${item.orderNumber}の完了を取り消します。`)) return;
      runAction([undo], async () => {
        await api('POST', `/work-lists/${id}/items/${item.id}/undo`);
        await load();
      });
    });
    label.append(undo);
  }
  return label;
}

function createItem(item) {
  const done = Boolean(item.completedAt);
  let action = element('span', { className: 'meta', text: ORDER_STATUS_LABELS[item.status] });
  if (done) action = doneLabel(item);
  else if (list.status === LIST_STATUS.IN_PROGRESS) action = itemForm(item);
  return element('li', { className: `item${done ? ' done' : ''}` }, [
    element('div', { className: 'shelf' }, [element('small', { text: '棚番号' }), document.createTextNode(item.shelfCode)]),
    element('div', { className: 'what' }, [
      element('div', { className: 'product', text: `${item.productCode} ${item.productName}` }),
      element('div', { className: 'quantity', text: `数量 ${formatNumber(item.quantity)}` }),
      element('div', { className: 'meta', text: `${item.orderNumber} / ${item.customerName}(${item.prefecture})` }),
    ]),
    action,
  ]);
}

async function load() {
  ({ workList: list } = await api('GET', `/work-lists/${id}`));
  const title = `作業リスト${list.id}(${formatDay(list.shipDate)})`;
  document.title = `${title} | 倉庫作業管理`;
  $('#title').textContent = title;
  $('#summary').textContent = `${LIST_STATUS_LABELS[list.status]} ・ ${list.completed} / ${list.total}件 完了`;
  $('.meter').setAttribute('aria-valuemax', list.total);
  $('.meter').setAttribute('aria-valuenow', list.completed);
  $('.meter div').style.width = `${list.total === 0 ? 0 : (list.completed / list.total) * 100}%`;
  $('#guide').textContent = GUIDES[list.status];
  $('#start').hidden = list.status !== LIST_STATUS.NOT_STARTED;
  $('#delete').hidden = !(list.status === LIST_STATUS.NOT_STARTED && user.role === ROLE.ADMIN);
  $('#ship').hidden = list.status !== LIST_STATUS.IN_PROGRESS;
  $('#ship').disabled = list.completed < list.total;
  $('#shortages').hidden = list.shortages.length === 0;
  $('#shortages ul').replaceChildren(...list.shortages.map((s) => element('li', {
    text: `${s.productCode} ${s.name}: 必要 ${formatNumber(s.quantity)} / 在庫 ${formatNumber(s.stock)}`,
  })));
  $('#items').replaceChildren(...list.items.map(createItem));
}

const listButtons = () => document.querySelectorAll('.list-actions button');
$('#print').addEventListener('click', () => window.print());
$('#start').addEventListener('click', () => runAction(listButtons(), async () => {
  await api('POST', `/work-lists/${id}/start`);
  await load();
  showMessage('作業を開始しました。', 'success');
  document.querySelector('.item input')?.focus();
}));
$('#ship').addEventListener('click', () => {
  if (!window.confirm(`${list.total}件を「配送中」にします。`)) return;
  runAction(listButtons(), async () => {
    await api('POST', `/work-lists/${id}/ship`);
    await load();
    showMessage(`${list.total}件を「配送中」にしました。`, 'success');
  });
});
$('#delete').addEventListener('click', () => {
  if (!window.confirm('この作業リストを削除します。データは「受注済」のまま、作業リストから外れます。')) return;
  runAction(listButtons(), async () => {
    await api('DELETE', `/work-lists/${id}`);
    location.replace('/work-lists.html');
  });
});

user = await startPage();
if (user) await runAction([], load);
