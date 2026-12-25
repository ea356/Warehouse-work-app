import {
  api, element, formatDay, formatNumber, ORDER_STATUS, ORDER_STATUS_LABELS, runAction, startPage,
} from './common.js';

// [ステータス, 表示名, 色]
const STAGES = [
  [ORDER_STATUS.ORDERED, 'var(--stage-1)'], [ORDER_STATUS.PICKING, 'var(--stage-2)'],
  [ORDER_STATUS.IN_TRANSIT, 'var(--stage-3)'], [ORDER_STATUS.DELIVERED, 'var(--stage-4)'],
].map(([status, color]) => [status, ORDER_STATUS_LABELS[status], color]);
const $ = (selector) => document.querySelector(selector);
const form = $('#range');
const tooltip = $('#tooltip');

const percent = ({ shipped, total }) => (total === 0 ? 0 : Math.round((shipped / total) * 100));
const swatch = (color) => {
  const node = element('span', { className: 'swatch' });
  node.style.background = color;
  return node;
};
const count = (value) => element('td', { text: formatNumber(value), className: value === 0 ? 'number zero' : 'number' });

// ツールチップ: 値を先に、名前を後に。同じ内容を、帯にフォーカスしたときにも表示する
function showTooltip(rows, x, y) {
  tooltip.replaceChildren(...rows.map(([label, color, value, total]) => {
    const key = element('span', { className: 'key' });
    key.style.background = color;
    return element('div', { className: 'row' }, [
      key, element('strong', { text: `${formatNumber(value)}件` }),
      element('span', { text: `${label}(${total === 0 ? 0 : Math.round((value / total) * 100)}%)` }),
    ]);
  }));
  tooltip.hidden = false;
  const { width, height } = tooltip.getBoundingClientRect();
  tooltip.style.left = `${Math.min(x + 12, innerWidth - width - 8)}px`;
  tooltip.style.top = `${y - height - 12 < 8 ? y + 16 : y - height - 12}px`;
}
const hideTooltip = () => { tooltip.hidden = true; };

// ステータスごとに分けた帯。読み上げ用の説明も付ける
function segmentBar({ counts, total }, { dense = false, label }) {
  const parts = STAGES.map(([status, label, color]) => [label, color, counts[status], total]);
  const bar = element('div', { className: `segments${dense ? ' dense' : ''}${total === 0 ? ' empty' : ''}`, tabIndex: 0 });
  bar.setAttribute('role', 'img');
  bar.setAttribute('aria-label', `${label}: ${parts.map(([name, , value]) => `${name}${value}件`).join('、')}`);
  for (const part of parts) {
    if (part[2] === 0) continue;
    const segment = element('span');
    segment.style.flex = `${part[2]} 1 0`;
    segment.style.background = part[1];
    segment.addEventListener('pointermove', (event) => showTooltip([part], event.clientX, event.clientY));
    segment.addEventListener('pointerleave', hideTooltip);
    bar.append(segment);
  }
  bar.addEventListener('focus', () => {
    const rect = bar.getBoundingClientRect();
    showTooltip(parts, rect.left, rect.top);
  });
  bar.addEventListener('blur', hideTooltip);
  return bar;
}

function showSummary(summary) {
  const value = percent(summary);
  $('#progress-value').textContent = value;
  $('#progress-meter').setAttribute('aria-valuenow', value);
  $('#progress-meter div').style.width = `${value}%`;
  $('#progress-detail').textContent = `全${formatNumber(summary.total)}件のうち、出荷済み(配送中＋配送済)は${formatNumber(summary.shipped)}件`;
  $('#status-bar').replaceWith(Object.assign(segmentBar(summary, { label: 'ステータス別の件数' }), { id: 'status-bar' }));
  $('#status-tiles').replaceChildren(...STAGES.map(([status, label, color]) => element('li', {}, [
    element('div', { className: 'label' }, [swatch(color), element('span', { text: label })]),
    element('div', { className: 'value' }, [
      document.createTextNode(formatNumber(summary.counts[status])), element('small', { text: '件' }),
    ]),
  ])));
}

function showDays(days, today) {
  if (days.length === 0) {
    $('#days').replaceChildren(element('tr', {}, [element('td', { text: 'この期間の出荷データはありません。', colSpan: 8 })]));
    return;
  }
  $('#days').replaceChildren(...days.map((day) => {
    const dateCell = element('td', { text: formatDay(day.date) });
    if (day.date === today) dateCell.append(element('span', { text: '今日', className: 'today-label' }));
    return element('tr', { className: day.date === today ? 'today' : '' }, [
      dateCell,
      ...STAGES.map(([status]) => count(day.counts[status])),
      count(day.total),
      element('td', { text: `${percent(day)}%`, className: 'number' }),
      element('td', {}, [segmentBar(day, { dense: true, label: `${formatDay(day.date)}の内訳` })]),
    ]);
  }));
}

function showProducts(products) {
  if (products.length === 0) {
    $('#products').replaceChildren(element('tr', {}, [element('td', { text: 'この期間に未出荷のデータはありません。', colSpan: 6 })]));
    return;
  }
  $('#products').replaceChildren(...products.map((product) => {
    const short = product.shortage > 0;
    const judge = element('span', { className: `judge ${short ? 'short' : 'ok'}` }, [
      element('span', { className: `status-icon${short ? '' : ' good'}`, text: short ? '!' : '✓', ariaHidden: 'true' }),
      element('span', { text: short ? '在庫不足' : '在庫あり' }),
    ]);
    return element('tr', {}, [
      element('td', {}, [judge]),
      element('td', { text: `${product.productCode} ${product.name}` }),
      element('td', { text: product.shelfCode }),
      element('td', { text: formatNumber(product.quantity), className: 'number' }),
      element('td', { text: formatNumber(product.stock), className: 'number' }),
      count(product.shortage),
    ]);
  }));
}

function showOverdue({ count: total, orders }) {
  $('#overdue').hidden = total === 0;
  $('#overdue-title').textContent = `期限切れ ${formatNumber(total)}件`;
  $('#overdue tbody').replaceChildren(...orders.map((order) => element('tr', {}, [
    element('td', { text: order.orderNumber }),
    element('td', { text: formatDay(order.shipDate) }),
    element('td', { text: order.customerName }),
    element('td', { text: order.productName }),
    element('td', { text: formatNumber(order.quantity), className: 'number' }),
    element('td', { text: ORDER_STATUS_LABELS[order.status] }),
  ])));
  $('#overdue-more').textContent = total > orders.length ? `出荷日の古い順に${orders.length}件を表示しています。` : '';
}

async function load(range) {
  hideTooltip();
  const data = await api('GET', `/dashboard${range ? `?${new URLSearchParams(range)}` : ''}`);
  form.elements.from.value = data.from;
  form.elements.to.value = data.to;
  $('#range-note').textContent = data.isDefaultRange
    ? '今日以降で、出荷データのある日を3日分表示しています。'
    : `${formatDay(data.from)}〜${formatDay(data.to)}を表示しています。`;
  showOverdue(data.overdue);
  showSummary(data.summary);
  showDays(data.days, data.today);
  showProducts(data.products);
  $('#updated').textContent = `${new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })} 時点`;
}

$('#days-head').replaceChildren(
  element('th', { text: '出荷日' }),
  ...STAGES.map(([, label, color]) => element('th', { className: 'number' }, [swatch(color), document.createTextNode(label)])),
  element('th', { text: '合計', className: 'number' }),
  element('th', { text: '進捗率', className: 'number' }),
  element('th', { text: '内訳' }),
);
form.addEventListener('submit', (event) => {
  event.preventDefault();
  runAction(form.querySelectorAll('button'), () => load(Object.fromEntries(new FormData(form))));
});
$('#default-range').addEventListener('click', () => runAction(form.querySelectorAll('button'), () => load()));

// 天気は外部サービスから取るため、ダッシュボードの他の部分とは別に読み込む(失敗しても他に影響しない)
async function loadWeather() {
  const tbody = $('#weather');
  try {
    const { areas } = await api('GET', '/weather');
    const published = areas.map(({ publishedAt }) => publishedAt).filter(Boolean).sort().at(-1);
    const labels = ['今日', '明日', '明後日'];
    // 見出しに日付を添える(年は省く)
    labels.forEach((label, index) => {
      const date = areas.flatMap(({ days }) => days).find((day) => day.label === label)?.date;
      $('#weather-head').children[index + 1].replaceChildren(
        document.createTextNode(label), ...(date ? [element('small', { text: formatDay(date).slice(5) })] : []),
      );
    });
    tbody.replaceChildren(...areas.map(({ name, days }) => element('tr', {}, [
      element('th', { text: name, scope: 'row' }),
      ...labels.map((label) => {
        const day = days.find((item) => item.label === label);
        return day ? element('td', { text: day.telop }) : element('td', { text: '-', className: 'zero' });
      }),
    ])));
    if (published) {
      const time = new Date(published).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      $('#weather-title').after(element('p', { text: `${time} 発表`, className: 'hint' }));
    }
  } catch {
    tbody.replaceChildren(element('tr', {}, [element('td', { text: '天気を取得できませんでした。', colSpan: 4, className: 'hint' })]));
  }
}

if (await startPage()) {
  loadWeather();
  await runAction([], () => load());
}
