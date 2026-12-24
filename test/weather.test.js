import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createAdmin } from '../server/users.js';
import { WEATHER_AREAS, createWeatherService, parseForecast } from '../server/weather.js';
import { startTestServer } from './helpers.js';

// 外部サービスには接続せず、用意した応答を返す
const NOW = Date.parse('2026-12-24T03:00:00Z'); // 日本時間 12/24 12:00
const forecast = (telop = '晴れ', dates = ['2026-12-24', '2026-12-25', '2026-12-26']) => ({
  publicTime: '2026-12-24T11:00:00+09:00',
  forecasts: dates.map((date) => ({ date, telop, temperature: {}, chanceOfRain: {} })),
});
const response = (body, { status = 200, headers = {} } = {}) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json', ...headers } },
);

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({ url, options });
    return handler(url, calls.length);
  };
  return Object.assign(fn, { calls });
}
const noWait = async () => {};

test('4拠点の今日・明日・明後日の天気を返し、接続先は固定のURLだけ', async () => {
  const fetch = fakeFetch(() => response(forecast()));
  const waits = [];
  const service = createWeatherService({ fetch, now: () => NOW, wait: async (ms) => { waits.push(ms); } });
  const { areas } = await service.get();
  assert.deepEqual(areas.map(({ name }) => name), ['北海道', '東京', '大阪', '福岡']);
  assert.deepEqual(areas[0].days, [
    { date: '2026-12-24', telop: '晴れ', label: '今日' },
    { date: '2026-12-25', telop: '晴れ', label: '明日' },
    { date: '2026-12-26', telop: '晴れ', label: '明後日' },
  ]);
  assert.equal(areas[0].publishedAt, '2026-12-24T02:00:00.000Z');
  assert.deepEqual(fetch.calls.map(({ url }) => url),
    WEATHER_AREAS.map(({ cityId }) => `https://weather.tsukumijima.net/api/forecast/city/${cityId}`));
  assert.equal(fetch.calls[0].options.headers['User-Agent'], 'WarehouseWorkApp/1.0');
  assert.equal(fetch.calls[0].options.redirect, 'error');
  assert.ok(fetch.calls[0].options.signal);
  assert.deepEqual(waits, [600, 600, 600]); // 0.5秒以上あけて順番に呼ぶ
});

test('30分は保存したデータを使い、同時に開かれても問い合わせは1回', async () => {
  let now = NOW;
  const fetch = fakeFetch(() => response(forecast()));
  const service = createWeatherService({ fetch, now: () => now, wait: noWait });
  await Promise.all([service.get(), service.get(), service.get()]);
  assert.equal(fetch.calls.length, 4);
  now += 29 * 60 * 1000;
  await service.get();
  assert.equal(fetch.calls.length, 4);
  now += 2 * 60 * 1000;
  await service.get();
  assert.equal(fetch.calls.length, 8);
});

test('取得できない拠点は空で返し、前回のデータがあればそれを使う。5分後に取り直す', async () => {
  let now = NOW;
  let fail = new Set([2]);
  const fetch = fakeFetch((url, n) => (fail.has((n - 1) % 4) ? response('error', { status: 500 }) : response(forecast(`晴れ${n}`))));
  const service = createWeatherService({ fetch, now: () => now, wait: noWait });
  const first = await service.get();
  assert.deepEqual(first.areas[2], { name: '大阪', publishedAt: null, days: [] });
  assert.equal(first.areas[1].days[0].telop, '晴れ2');

  fail = new Set([1]);
  now += 5 * 60 * 1000;
  const second = await service.get();
  assert.equal(fetch.calls.length, 8);
  assert.equal(second.areas[1].days[0].telop, '晴れ2'); // 取れなかったので前回の分
  assert.equal(second.areas[2].days[0].telop, '晴れ7');
});

test('すべて取得できず、前回のデータもなければ503', async () => {
  const fetch = fakeFetch(() => { throw new TypeError('fetch failed'); });
  const service = createWeatherService({ fetch, now: () => NOW, wait: noWait });
  await assert.rejects(service.get(), { status: 503, message: '天気を取得できませんでした。' });
});

test('想定外の応答は使わない', async () => {
  const bad = [
    'not json',
    { forecasts: [] },
    { ...forecast(), publicTime: 'yesterday' },
    forecast('<script>'.repeat(10)),
    forecast('晴れ', ['12/24']),
    { ...forecast(), forecasts: [{ date: '2026-12-24', telop: 1 }] },
  ];
  for (const body of bad) {
    const service = createWeatherService({ fetch: fakeFetch(() => response(body)), now: () => NOW, wait: noWait });
    await assert.rejects(service.get(), { status: 503 });
  }
  const big = createWeatherService({
    fetch: fakeFetch(() => response(forecast(), { headers: { 'Content-Length': '200000' } })), now: () => NOW, wait: noWait,
  });
  await assert.rejects(big.get(), { status: 503 });
  // 画面には文字として表示するので、記号を含む短い文字列はそのまま返す(HTMLとしては解釈しない)
  assert.equal(parseForecast(forecast('<b>晴</b>')).days[0].telop, '<b>晴</b>');
});

test('日付が変わったら過ぎた日を除き、呼び方を今日からの日数で決める', async () => {
  let now = NOW;
  const service = createWeatherService({ fetch: fakeFetch(() => response(forecast())), now: () => now, wait: noWait });
  await service.get();
  now = Date.parse('2026-12-24T15:10:00Z'); // 日本時間 12/25 0:10(保存期間内)
  const { areas } = await service.get();
  assert.deepEqual(areas[0].days.map(({ date, label }) => [date, label]), [['2026-12-25', '今日'], ['2026-12-26', '明日']]);
});

let app;
afterEach(() => app?.close());

test('/api/weather はログインが必要で、外部の情報だけを返す', async () => {
  const service = createWeatherService({ fetch: fakeFetch(() => response(forecast())), now: () => NOW, wait: noWait });
  app = await startTestServer({ weather: service });
  const client = app.createClient();
  assert.equal((await client.request('GET', '/api/weather')).status, 401);
  await createAdmin(app.pool, { name: '管理者', email: 'admin@example.com', password: 'correct-horse-12' });
  await client.request('POST', '/api/auth/login', { email: 'admin@example.com', password: 'correct-horse-12' });
  const res = await client.request('GET', '/api/weather');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Object.keys(res.body.areas[0]), ['name', 'publishedAt', 'days']);

  const failing = createWeatherService({ fetch: fakeFetch(() => response('x', { status: 500 })), now: () => NOW, wait: noWait });
  await app.close();
  app = await startTestServer({ weather: failing });
  const other = app.createClient();
  await createAdmin(app.pool, { name: '管理者', email: 'admin@example.com', password: 'correct-horse-12' });
  await other.request('POST', '/api/auth/login', { email: 'admin@example.com', password: 'correct-horse-12' });
  const down = await other.request('GET', '/api/weather');
  assert.deepEqual([down.status, down.body], [503, { error: '天気を取得できませんでした。' }]);
});
