import { api, element, ROLE_LABELS, runAction, showMessage, startPage, STATUS_LABELS } from './common.js';

const tbody = document.querySelector('tbody');

function actionsFor(user) {
  const suspend = { text: '停止', change: { status: 'suspended' }, className: 'danger', confirm: `${user.name}さんのアカウントを停止します。ログイン中の場合は、すぐに使えなくなります。` };
  if (user.status === 'pending') {
    return [
      { text: '承認', change: { status: 'active' }, className: '' },
      { ...suspend, text: '却下', confirm: `${user.name}さんの登録を却下し、停止中にします。` },
    ];
  }
  if (user.status === 'suspended') return [{ text: '停止を解除', change: { status: 'active' }, className: 'secondary' }];
  const role = user.role === 'admin' ? 'worker' : 'admin';
  return [
    { text: `${ROLE_LABELS[role]}に変更`, change: { role }, className: 'secondary', confirm: `${user.name}さんの権限を「${ROLE_LABELS[role]}」に変更します。` },
    suspend,
  ];
}

function createRow(user) {
  const buttons = actionsFor(user).map((action) => {
    const button = element('button', { text: action.text, type: 'button', className: action.className });
    button.setAttribute('aria-label', `${user.name}さん: ${action.text}`);
    button.addEventListener('click', () => {
      if (action.confirm && !window.confirm(action.confirm)) return;
      runAction(tbody.querySelectorAll('button'), async () => {
        await api('PATCH', `/users/${user.id}`, action.change);
        // 自分の権限や状態を変えた場合は、使える画面が変わるのでホームへ戻る
        if (user.id === me.id) {
          location.replace('/');
          return;
        }
        await load();
        showMessage(`${user.name}さんのアカウントを更新しました。`, 'success');
      });
    });
    return button;
  });
  return element('tr', {}, [
    element('td', { text: user.name }),
    element('td', { text: user.email }),
    element('td', { text: ROLE_LABELS[user.role] }),
    element('td', {}, [element('span', { text: STATUS_LABELS[user.status], className: `status ${user.status}` })]),
    element('td', { text: new Date(user.createdAt).toLocaleDateString('ja-JP') }),
    element('td', { className: 'actions' }, [element('div', {}, buttons)]),
  ]);
}

async function load() {
  const { users } = await api('GET', '/users');
  tbody.replaceChildren(...users.map(createRow));
}

const me = await startPage({ adminOnly: true });
if (me) await runAction([], load);
