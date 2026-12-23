import { api, element, runAction, showMessage, startPage } from './common.js';

const HEADERS = ['行', '確認結果', '注文番号', '出荷日', '顧客名', '製品番号', '製品名', '注文数', '都道府県', 'ステータス', '単価', '金額'];
const form = document.querySelector('form');
const preview = document.querySelector('#preview');
const importButton = document.querySelector('#import');
let checkedFile = null;

function createRow({ line, errors, warnings, values }) {
  const notes = [
    ...errors.map((text) => element('div', { text: `エラー: ${text}`, className: 'note-error' })),
    ...warnings.map((text) => element('div', { text: `注意: ${text}`, className: 'note-warning' })),
  ];
  const [orderNumber, ...rest] = values;
  return element('tr', {}, [
    element('td', { text: line }),
    element('td', {}, notes.length > 0 ? notes : [element('span', { text: 'OK' })]),
    element('td', { text: orderNumber || '(自動)' }),
    ...rest.map((text) => element('td', { text })),
  ]);
}

form.elements.file.addEventListener('change', () => {
  preview.hidden = true;
  checkedFile = null;
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  preview.hidden = true;
  const file = form.elements.file.files[0];
  runAction([form.querySelector('button')], async () => {
    const result = await api('POST', '/orders/import/preview', file);
    checkedFile = file;
    const parts = [`全${result.total}行`, `エラー${result.errorCount}行`, `注意${result.warningCount}行`];
    document.querySelector('#summary').textContent = parts.join(' / ');
    importButton.textContent = `${result.total}件を取り込む`;
    importButton.hidden = result.errorCount > 0;
    const order = (row) => (row.errors.length > 0 ? 0 : row.warnings.length > 0 ? 1 : 2);
    preview.querySelector('tbody').replaceChildren(
      ...result.rows.toSorted((a, b) => order(a) - order(b) || a.line - b.line).map(createRow),
    );
    preview.hidden = false;
    if (result.errorCount > 0) showMessage('エラーの行をCSVファイルで直してから、もう一度選択してください。まだ1件も取り込んでいません。');
  });
});

importButton.addEventListener('click', () => {
  runAction([importButton], async () => {
    const { count } = await api('POST', '/orders/import', checkedFile);
    form.reset();
    preview.hidden = true;
    checkedFile = null;
    showMessage(`${count}件を取り込みました。`, 'success');
  });
});

preview.querySelector('thead tr').replaceChildren(...HEADERS.map((text) => element('th', { text })));
await startPage({ adminOnly: true });
