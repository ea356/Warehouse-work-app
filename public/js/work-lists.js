import {
  api, element, formatDay, formatNumber, LIST_STATUS, LIST_STATUS_LABELS, ROLE, runAction, showMessage, startPage,
} from './common.js';

const $ = (selector) => document.querySelector(selector);
let status = 'open'; // 表示するタブ。open: 未着手と作業中、done: 完了

function meter(completed, total) {
  const bar = element('div', { className: 'meter' }, [element('div')]);
  bar.firstChild.style.width = `${total === 0 ? 0 : (completed / total) * 100}%`;
  bar.setAttribute('aria-hidden', 'true');
  return element('div', { className: 'mini-meter' }, [bar, element('span', { text: `${completed} / ${total}件` })]);
}

async function loadLists() {
  const { workLists } = await api('GET', `/work-lists?status=${status}`);
  $('#lists').replaceChildren(...(workLists.length > 0 ? workLists.map((list) => element('tr', {}, [
    element('td', { text: formatDay(list.shipDate) }),
    element('td', { text: `作業リスト${list.id}` }),
    element('td', {}, [element('span', { text: LIST_STATUS_LABELS[list.status], className: `list-status ${list.status}` })]),
    element('td', {}, [meter(list.completed, list.total)]),
    element('td', { className: 'actions' }, [element('div', {}, [
      element('a', { href: `/work-list.html?id=${list.id}`, text: list.status === LIST_STATUS.COMPLETED ? '内容を見る' : '開く', ariaLabel: `作業リスト${list.id}を開く` }),
    ])]),
  ])) : [element('tr', {}, [element('td', { text: '作業リストはありません。', colSpan: 5 })])]));
}

async function loadCandidates() {
  const { candidates } = await api('GET', '/work-lists/candidates');
  $('#candidates').replaceChildren(...(candidates.length > 0 ? candidates.map(({ shipDate, count }) => {
    const button = element('button', { text: '作成', type: 'button', ariaLabel: `${formatDay(shipDate)}の作業リストを作成` });
    button.addEventListener('click', () => runAction(document.querySelectorAll('#create button'), async () => {
      const created = await api('POST', '/work-lists', { shipDate });
      await Promise.all([loadCandidates(), loadLists()]);
      showMessage(`${formatDay(shipDate)}の作業リスト${created.id}を作成しました(${created.count}件)。`, 'success');
    }));
    return element('tr', {}, [
      element('td', { text: formatDay(shipDate) }),
      element('td', { text: formatNumber(count), className: 'number' }),
      element('td', { className: 'actions' }, [element('div', {}, [button])]),
    ]);
  }) : [element('tr', {}, [element('td', { text: '作業リストを作れるデータはありません。', colSpan: 3 })])]));
}

for (const tab of document.querySelectorAll('[role=tab]')) {
  tab.addEventListener('click', () => runAction([], async () => {
    status = tab.dataset.status;
    for (const each of document.querySelectorAll('[role=tab]')) each.setAttribute('aria-selected', String(each === tab));
    await loadLists();
  }));
}

const user = await startPage();
if (user) {
  const isAdmin = user.role === ROLE.ADMIN;
  $('#create').hidden = !isAdmin;
  await runAction([], () => Promise.all([loadLists(), ...(isAdmin ? [loadCandidates()] : [])]));
}
