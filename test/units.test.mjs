import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, mapLimit } from '../scripts/lib/github.mjs';
import { backfillFrom, createTimeline, dailySeries, rank } from '../scripts/lib/boards.mjs';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const T = Date.parse('2026-12-31T23:17:00Z');
const snap = (at, entries) => ({ at, stars: new Map(entries) });

test('兩次執行差 26 小時，仍然算出 24 小時的增加量', () => {
  const starsAt = createTimeline({ snapshots: [snap(T - 26 * HOUR, [[1, 1000]]), snap(T, [[1, 1260]])], backfill: new Map() });
  assert.equal(1260 - starsAt(1, T - DAY), 240);
});

test('漏跑一天時，增加量平均分到兩天', () => {
  const starsAt = createTimeline({ snapshots: [snap(T - 2 * DAY, [[1, 1000]]), snap(T, [[1, 1200]])], backfill: new Map() });
  assert.deepEqual(dailySeries(starsAt, 1, T).slice(-3), [null, 100, 100]);
});

test('沒有資料時回答不知道，不亂猜', () => {
  const starsAt = createTimeline({ snapshots: [snap(T - DAY, [[1, 1000]]), snap(T, [[1, 1100], [2, 5000]])], backfill: new Map() });
  assert.equal(starsAt(1, T - 7 * DAY), undefined);
  assert.equal(starsAt(2, T - DAY), undefined);
});

test('第二次執行只隔 17 小時，會推算成 24 小時', () => {
  const starsAt = createTimeline({ snapshots: [snap(T - 17 * HOUR, [[1, 1000]]), snap(T, [[1, 1170]])], backfill: new Map() });
  assert.equal(1170 - starsAt(1, T - DAY), 240);
});

// 每天固定 pace 顆的專案，在 t 那一刻 API 會怎麼回應（冬天的太平洋時間是 UTC-8）
function steadyWeeks(pace, t) {
  const local = t - 8 * HOUR;
  const today = Math.floor(local / DAY) * DAY;
  const sunday = today - new Date(today).getUTCDay() * DAY;
  return Array.from({ length: 6 }, (_, w) => {
    const week = sunday - w * 7 * DAY;
    const days = Array.from({ length: 7 }, (_, i) => {
      const day = week + i * DAY;
      return day > today ? 0 : day === today ? Math.round((pace * (local - today)) / DAY) : pace;
    });
    return { week: week / 1000, days };
  });
}

test('歷史回補：每天固定 240 顆時，往回推的數字也是每天 240 顆', () => {
  // 額度不夠時要等一小時以上才拿得到歷史，可能已經跨到下一天，結果都要一樣
  for (const wait of [0, 1, 5, 10]) {
    const { back } = backfillFrom({ weeks: steadyWeeks(240, T + wait * HOUR), stars: 10_000, at: T, fetchedAt: T + wait * HOUR });
    assert.equal(back.length, 30);
    back.forEach((n, i) => assert.ok(Math.abs(n - (10_000 - 240 * (i + 1))) <= 1, `晚 ${wait} 小時、${i + 1} 天前：${n}`));
  }
});

test('歷史回補：專案建立之前是 0 顆', () => {
  const { back } = backfillFrom({ weeks: steadyWeeks(240, T), stars: 5000, at: T, created: T - 2.5 * DAY });
  assert.deepEqual(back.slice(0, 4), [4760, 4520, 0, 0]);
});

test('歷史回補：上次快照沒有它，代表當時不到門檻；但暫時消失的大專案不能這樣算', () => {
  // 今天的統計日已經有 900 顆，昨天整天 600 顆
  const weeks = steadyWeeks(0, T);
  weeks[0].days[3] = 600;
  weeks[0].days[4] = 900;
  const absent = { at: T - DAY, below: 1000 };
  const plain = backfillFrom({ weeks, stars: 2400, at: T }).back;
  const small = backfillFrom({ weeks, stars: 2400, at: T, absent }).back;
  const big = backfillFrom({ weeks, stars: 52_400, at: T, absent }).back;
  assert.ok(plain[0] > 1200, '只按時間比例算，會以為一天前就有 1,200 多顆');
  assert.deepEqual(small.slice(0, 3), [999, 900, 900]);
  assert.ok(big[0] > 51_000, '大專案不能突然變成多了五萬顆');
});

test('回補資料和之後的快照可以接起來', () => {
  const back = Array.from({ length: 30 }, (_, i) => 2000 - 10 * (i + 1));
  const starsAt = createTimeline({
    snapshots: [snap(T - DAY, [[1, 2000]]), snap(T, [[1, 2050]])],
    backfill: new Map([[1, { at: T - DAY, back }]]),
  });
  const days = dailySeries(starsAt, 1, T);
  assert.equal(days.at(-1), 50);
  assert.ok(days.slice(0, -1).every((n) => n === 10));
});

test('爬升率的分母最少 1,000', () => {
  const repo = (id, stars) => ({ id, stars });
  const starsAt = createTimeline({
    snapshots: [snap(T - DAY, [[1, 1], [2, 2000]]), snap(T, [[1, 3001], [2, 9000]])],
    backfill: new Map(),
  });
  const boards = rank({ repos: new Map([[1, repo(1, 3001)], [2, repo(2, 9000)]]), starsAt, at: T, minStars: 1000, size: 10 });
  // 1 號：3000 / 1000 = 3 倍；2 號：7000 / 2000 = 3.5 倍
  assert.deepEqual(boards.climb['1d'].map((r) => r.id), [2, 1]);
});

// replies 是依序的回應，或是「給時間、回傳回應」的函式
function scripted(replies) {
  const waits = [];
  let t = 1_000_000;
  let calls = 0;
  const gh = createClient({
    log: () => {}, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; },
    fetch: async () => { calls++; const r = typeof replies === 'function' ? replies(t) : replies.shift(); if (r instanceof Error) throw r; return new Response(r.body ?? '{"ok":true}', { status: r.status ?? 200, headers: r.headers }); },
  });
  return { gh, waits, calls: () => calls };
}

test('額度用完會等到重置才繼續', async () => {
  const { gh, waits } = scripted([{ headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1060' } }, {}]);
  await gh.get('/a');
  await gh.get('/b');
  assert.equal(waits.reduce((a, b) => a + b, 0), 63_000);
});

test('本機時鐘比 GitHub 快 10 秒：多等一下，不會把重試次數用光', async () => {
  const spent = { status: 403, body: '{"message":"API rate limit exceeded"}', headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1060' } };
  const { gh, waits, calls } = scripted((t) => (calls() === 1 || t < 1_071_000 ? spent : {}));
  assert.deepEqual(await gh.get('/a'), { ok: true });
  assert.ok(calls() <= 5, `問了 ${calls()} 次`);
  assert.ok(waits.reduce((a, b) => a + b, 0) < 90_000);
});

test('短暫錯誤、斷線和不完整的回應會重試', async () => {
  const { gh, calls } = scripted([{ status: 502 }, new TypeError('斷線'), { body: '{"半截' }, {}]);
  assert.deepEqual(await gh.get('/a'), { ok: true });
  assert.equal(calls(), 4);
});

test('Retry-After 會照指定秒數等待', async () => {
  const { gh, waits } = scripted([{ status: 403, headers: { 'retry-after': '42' } }, {}]);
  await gh.get('/a');
  assert.deepEqual(waits, [42_000]);
});

test('真正沒有權限的 403 不會一直重試', async () => {
  const { gh, calls } = scripted([{ status: 403, body: '{"message":"Resource not accessible by integration"}' }]);
  await assert.rejects(gh.get('/a'), /403/);
  assert.equal(calls(), 1);
});

test('mapLimit 維持順序且不超過同時上限', async () => {
  let active = 0, peak = 0;
  const out = await mapLimit([5, 1, 3, 2], 2, async (n) => { peak = Math.max(peak, ++active); await new Promise((r) => setTimeout(r, n)); active--; return n * 2; });
  assert.deepEqual(out, [10, 2, 6, 4]);
  assert.equal(peak, 2);
});
