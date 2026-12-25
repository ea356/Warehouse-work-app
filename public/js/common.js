// 状態と権限の値(サーバーの server/statuses.js と同じ値)と、画面に出す日本語の表示名
export const ORDER_STATUS = Object.freeze({
  ORDERED: 'ordered', PICKING: 'picking', IN_TRANSIT: 'in_transit', DELIVERED: 'delivered',
});
export const ORDER_STATUSES = Object.freeze(Object.values(ORDER_STATUS)); // 進む順番
export const ORDER_STATUS_LABELS = Object.freeze({
  ordered: '受注済', picking: '出荷作業中', in_transit: '配送中', delivered: '配送済',
});
export const LIST_STATUS = Object.freeze({ NOT_STARTED: 'not_started', IN_PROGRESS: 'in_progress', COMPLETED: 'completed' });
export const LIST_STATUS_LABELS = Object.freeze({ not_started: '未着手', in_progress: '作業中', completed: '完了' });
export const USER_STATUS = Object.freeze({ PENDING: 'pending', ACTIVE: 'active', SUSPENDED: 'suspended' });
export const USER_STATUS_LABELS = Object.freeze({ pending: '承認待ち', active: '利用中', suspended: '停止中' });
export const ROLE = Object.freeze({ ADMIN: 'admin', WORKER: 'worker' });
export const ROLE_LABELS = Object.freeze({ admin: '管理者', worker: '作業者' });

export const formatDate = (iso) => iso.replaceAll('-', '/');
const weekday = (iso) => new Intl.DateTimeFormat('ja-JP', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
export const formatDay = (iso) => `${formatDate(iso)}(${weekday(iso)})`;
export const formatNumber = (value) => value.toLocaleString('ja-JP');

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function api(method, path, body) {
  const isFile = body instanceof Blob;
  const type = isFile ? 'text/csv' : 'application/json';
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': type },
      body: body === undefined || isFile ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'サーバーに接続できません。通信状態を確認してください。');
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? 'エラーが発生しました。');
  return data;
}

// 文字は必ず textContent で入れる(HTMLとして解釈させない)
export function element(tag, { text, ...props } = {}, children = []) {
  const node = Object.assign(document.createElement(tag), props);
  if (text !== undefined) node.textContent = text;
  node.append(...children);
  return node;
}

export function showMessage(text, type = 'error') {
  const area = document.querySelector('#message');
  area.replaceChildren(...(text ? [element('p', { text, className: `message ${type}` })] : []));
}

// 送信中はボタンを押せなくし、失敗したら理由を表示する
export async function runAction(buttons, action) {
  showMessage('');
  for (const button of buttons) button.disabled = true;
  try {
    await action();
  } catch (error) {
    if (error.status === 401 && document.querySelector('.site-header')) {
      location.replace('/login.html');
      return;
    }
    if (!(error instanceof ApiError)) console.error(error);
    showMessage(error instanceof ApiError ? error.message : '画面の処理でエラーが発生しました。');
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

// 「前へ / 次へ」のボタンと件数を表示する
export function showPager({ total, page, pageSize }, onMove) {
  const last = Math.max(1, Math.ceil(total / pageSize));
  const button = (text, target) => {
    const node = element('button', { text, type: 'button', className: 'secondary', disabled: target < 1 || target > last });
    node.addEventListener('click', () => onMove(target));
    return node;
  };
  document.querySelector('#pager').replaceChildren(
    element('span', { text: `全${formatNumber(total)}件(${page} / ${last}ページ)` }),
    button('前へ', page - 1),
    button('次へ', page + 1),
  );
}

// ログインを確認し、共通のヘッダーを表示する。権限の判定はサーバーでも行う
export async function startPage({ adminOnly = false } = {}) {
  let user;
  try {
    ({ user } = await api('GET', '/auth/me'));
  } catch (error) {
    if (error.status === 401) location.replace('/login.html');
    else showMessage(error.message);
    return null;
  }
  if (adminOnly && user.role !== ROLE.ADMIN) {
    location.replace('/');
    return null;
  }
  const links = [['/', 'ダッシュボード'], ['/work-lists.html', '作業リスト'], ...(user.role === ROLE.ADMIN ? [
    ['/orders.html', '出荷データ'], ['/import.html', 'CSV取込'],
    ['/users.html', 'アカウント管理'], ['/history.html', '変更履歴'],
  ] : [])];
  const logout = element('button', { text: 'ログアウト', type: 'button', className: 'secondary' });
  logout.addEventListener('click', () => runAction([logout], async () => {
    await api('POST', '/auth/logout');
    location.replace('/login.html');
  }));
  const nav = element('nav', { ariaLabel: 'メインメニュー' }, links.map(([href, text]) => {
    const link = element('a', { href, text });
    if (location.pathname === href || (href === '/work-lists.html' && location.pathname === '/work-list.html')) {
      link.setAttribute('aria-current', 'page');
    }
    return link;
  }));
  document.body.prepend(element('header', { className: 'site-header' }, [
    element('strong', { text: '倉庫作業管理' }),
    nav,
    element('span', { className: 'user', text: `${user.name}(${ROLE_LABELS[user.role]})` }),
    logout,
  ]));
  document.querySelector('#content').hidden = false;
  return user;
}
