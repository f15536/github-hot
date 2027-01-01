// 榜單計算。這個檔案只有純函式，不碰網路也不碰檔案。

import { DAY } from './store.mjs';

export const PERIODS = { '1d': 1, '7d': 7, '30d': 30 };
export const MIN_GAIN = { '1d': 20, '7d': 50, '30d': 100 };
const WINDOW = 30;

/* ---------- 從 star history API 回推過去的 star 數 ---------- */

// API 的「一天」不是照 UTC 切。實測和美國太平洋時間一致。
const ZONE = 'America/Los_Angeles';

function localDay(at) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(at)).map(({ type, value }) => [type, value]));
  return { label: Date.parse(`${p.year}-${p.month}-${p.day}`), midnight: at - (Number(p.hour) * 60 + Number(p.minute)) * 60_000 };
}

// weeks      API 的原始回應：每週一筆，days 有七格、從週日開始
// stars      at 當時的 star 數
// fetchedAt  拿到歷史的時間，額度不夠時可能比 at 晚好幾個小時
// created    專案建立時間
// absent     { at, below }：在 at 那次快照裡沒有這個專案，代表當時不到 below 顆
// 回傳 back，back[k-1] 是「at 的 k 天前同一時刻」的 star 數
export function backfillFrom({ weeks, stars, at, fetchedAt = at, created = 0, absent = null }) {
  const perDay = new Map();
  for (const { week, days } of weeks) days.forEach((n, i) => perDay.set((week + i * 86400) * 1000, n));
  const today = localDay(fetchedAt);

  // 從 t 到抓取當下增加了多少。t 落在某一天中間時，那一天按時間比例算。
  function gainedSince(t) {
    let sum = 0;
    for (let label = today.label, from = today.midnight, to = fetchedAt; to > t; label -= DAY, to = from, from -= DAY) {
      const n = perDay.get(label) ?? 0;
      sum += t > from ? (n * (to - t)) / (to - from) : n;
    }
    return sum;
  }
  const later = gainedSince(at);
  const starsThen = (t) => (t < created ? 0 : Math.max(0, Math.round(stars - (gainedSince(t) - later))));
  const back = Array.from({ length: WINDOW }, (_, i) => starsThen(at - (i + 1) * DAY));

  // 按時間比例算，會把爆紅當天的增加量攤平。已知當時不到門檻，就不該超過它。
  // 那天一開始就超過門檻的不套用：那是暫時設為私人或漏抓的大專案，套用了會憑空多出幾萬顆。
  if (absent && starsThen(localDay(absent.at).midnight) < absent.below) {
    const since = Math.round((at - absent.at) / DAY);
    back.forEach((n, i) => { if (i + 1 >= since) back[i] = Math.min(n, absent.below - 1); });
  }
  return { at, back };
}

/* ---------- 任意時間點的 star 數 ---------- */

const between = (a, b, t) => Math.round(a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0]));

// 每次執行的時間不會剛好差 24 小時，偶爾還會漏跑，所以用前後兩筆資料內插出準確時刻的數字。
// 優先順序：兩筆快照內插 → 歷史回補 → 用最早兩筆快照往前推（最多推半天）→ 不知道（undefined）
export function createTimeline({ snapshots, backfill }) {
  return function starsAt(id, t) {
    let after = null;
    let latest = null;
    for (let i = snapshots.length - 1; i >= 0; i--) {
      const n = snapshots[i].stars.get(id);
      if (n === undefined) {
        if (after) break; // 那次沒有它，代表曾經掉到門檻以下，更早的快照接不起來
        continue;
      }
      const point = [snapshots[i].at, n];
      latest ??= point;
      if (point[0] === t) return n;
      if (point[0] < t) return after ? between(point, after, t) : undefined;
      after = point;
    }

    const past = backfill.get(id);
    if (past) {
      const k = Math.ceil((past.at - t) / DAY);
      if (k >= 1 && k <= past.back.length) {
        const older = [past.at - k * DAY, past.back[k - 1]];
        const newer = k > 1 ? [past.at - (k - 1) * DAY, past.back[k - 2]] : after;
        return newer && newer[0] > older[0] ? between(older, newer, t) : older[1];
      }
    }

    if (after && latest[0] - after[0] >= DAY / 2 && after[0] - t <= DAY / 2) return Math.max(0, between(after, latest, t));
    return undefined;
  };
}

// 最近 30 天每天增加多少，由舊到新。查不到的日子是 null。
export function dailySeries(starsAt, id, at) {
  const marks = Array.from({ length: WINDOW + 1 }, (_, i) => starsAt(id, at - (WINDOW - i) * DAY));
  return marks.slice(1).map((n, i) => (n === undefined || marks[i] === undefined ? null : n - marks[i]));
}

/* ---------- 排名 ---------- */

export function rank({ repos, starsAt, at, minStars, size }) {
  const all = [...repos.values()];
  const boards = { gain: {}, climb: {}, covered: {} };
  for (const [key, days] of Object.entries(PERIODS)) {
    const rows = [];
    let covered = 0;
    for (const repo of all) {
      const from = starsAt(repo.id, at - days * DAY);
      if (from === undefined) continue;
      covered++;
      const gain = repo.stars - from;
      // 期初不到門檻的一律當成門檻，否則從 1 顆漲到 1 萬顆會變成一百萬 %
      if (gain >= MIN_GAIN[key]) rows.push({ repo, gain, rate: gain / Math.max(from, minStars) });
    }
    const top = (by) => rows.sort((a, b) => b[by] - a[by] || b.repo.stars - a.repo.stars).slice(0, size).map((x) => x.repo);
    boards.gain[key] = top('gain');
    boards.climb[key] = top('rate');
    boards.covered[key] = covered;
  }
  boards.total = all.sort((a, b) => b.stars - a.stars).slice(0, size);
  return boards;
}

export const members = (boards) =>
  new Set([...Object.values(boards.gain), ...Object.values(boards.climb), boards.total].flat());

// 決定今天要替哪些專案回補歷史，依序是：
//   1. 已經上榜的，走勢圖要用
//   2. 剛跨過門檻的。沒有舊數字可比，可能是多年的小專案一夕爆紅，一定要查
//   3. 其他看起來正在漲的，快的優先
export function pickForHistory({ repos, boards, starsAt, snapshots, at, budget }) {
  const lacking = (r) => Object.values(PERIODS).some((days) => starsAt(r.id, at - days * DAY) === undefined);
  // 平均每天幾顆：看歷來平均，也看跟每一份舊快照相比的速度，取最快的。
  // 只看歷來平均的話，會漏掉「多年老專案突然爆紅」。
  const heat = (r) => {
    let best = r.stars / Math.max(1, (at - Date.parse(r.created)) / DAY);
    for (const s of snapshots) {
      const n = s.stars.get(r.id);
      if (n !== undefined && s.at < at) best = Math.max(best, ((r.stars - n) * DAY) / (at - s.at));
    }
    return best;
  };
  const listed = members(boards);
  const latest = snapshots.at(-1)?.stars;
  const urgency = (r) => (listed.has(r) ? 2 : latest && !latest.has(r.id) ? 1 : 0);
  return [...repos.values()].filter(lacking)
    .map((repo) => ({ repo, urgent: urgency(repo), heat: heat(repo) }))
    .filter((x) => x.urgent || x.heat >= MIN_GAIN['30d'] / WINDOW) // 平均每天不到這個數字，30 天榜一定進不去
    .sort((x, y) => y.urgent - x.urgent || y.heat - x.heat)
    .slice(0, budget)
    .map((x) => x.repo);
}
