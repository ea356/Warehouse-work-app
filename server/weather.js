import { HttpError } from './http-error.js';

// 天気予報 API(livedoor 天気互換) https://weather.tsukumijima.net/
// 気象庁の予報を、今日・明日・明後日の3日分にまとめて返す外部サービス。
// 接続先は下の固定のIDだけにする(利用者の入力を接続先に使わない)
const ENDPOINT = 'https://weather.tsukumijima.net/api/forecast/city/';
export const WEATHER_AREAS = [
  { name: '北海道', cityId: '016010' }, // 札幌
  { name: '東京', cityId: '130010' },
  { name: '大阪', cityId: '270000' },
  { name: '福岡', cityId: '400010' },
];

const CACHE_MS = 30 * 60 * 1000; // 取得した天気を使い回す時間
const RETRY_MS = 5 * 60 * 1000; // 一部の拠点が取れなかったときは、早めに取り直す
const TIMEOUT_MS = 5000;
const GAP_MS = 600; // 利用条件: 連続して呼ぶときは0.5秒以上あける
const MAX_BYTES = 100_000;
const USER_AGENT = 'WarehouseWorkApp/1.0';
const DATE_LABELS = ['今日', '明日', '明後日'];

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const jstToday = (now) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(now);
const isText = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;

// 外部から届いたデータは信用しない。想定した形の項目だけを取り出し、それ以外は失敗とする
export function parseForecast(data) {
  const forecasts = data?.forecasts;
  if (!Array.isArray(forecasts) || forecasts.length === 0 || forecasts.length > 3) throw new Error('形式が違います');
  if (!isText(data.publicTime, 40) || Number.isNaN(Date.parse(data.publicTime))) throw new Error('形式が違います');
  const days = forecasts.map((day) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day?.date) || !isText(day.telop, 30)) throw new Error('形式が違います');
    return { date: day.date, telop: day.telop };
  });
  return { publishedAt: new Date(data.publicTime).toISOString(), days };
}

async function fetchArea(fetchFn, cityId) {
  const res = await fetchFn(ENDPOINT + cityId, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    redirect: 'error', // 別の場所へ転送されても付いていかない
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (Number(res.headers.get('content-length')) > MAX_BYTES) throw new Error('大きすぎます');
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error('大きすぎます');
  return parseForecast(JSON.parse(text));
}

// fetch, now, wait: テストで外部に接続しないよう差し替えるときだけ渡す
export function createWeatherService({ fetch: fetchFn = globalThis.fetch, now = Date.now, wait = sleep } = {}) {
  const latest = new Map(); // 拠点ごとの、最後に取得できた予報
  let expiresAt = 0;
  let refreshing = null;

  async function refresh() {
    let failed = false;
    for (const [index, area] of WEATHER_AREAS.entries()) {
      if (index > 0) await wait(GAP_MS);
      try {
        latest.set(area.cityId, await fetchArea(fetchFn, area.cityId));
      } catch (error) {
        failed = true;
        console.error('天気を取得できませんでした:', area.name, error.name);
      }
    }
    expiresAt = now() + (failed ? RETRY_MS : CACHE_MS);
  }

  return {
    async get() {
      if (now() >= expiresAt) {
        // 同時に開かれても、外部への問い合わせは1回にまとめる
        refreshing ??= refresh().finally(() => { refreshing = null; });
        await refreshing;
      }
      if (latest.size === 0) throw new HttpError(503, '天気を取得できませんでした。');
      const today = jstToday(now());
      return {
        areas: WEATHER_AREAS.map(({ name, cityId }) => {
          const forecast = latest.get(cityId);
          if (!forecast) return { name, publishedAt: null, days: [] };
          // 日付が変わった後の古い予報は、過ぎた日を除く。呼び方は今日からの日数で決める
          const days = forecast.days.filter(({ date }) => date >= today).map((day) => ({
            ...day,
            label: DATE_LABELS[(Date.parse(day.date) - Date.parse(today)) / 86_400_000] ?? '',
          }));
          return { name, publishedAt: forecast.publishedAt, days };
        }),
      };
    },
  };
}
