// 每日流程：抓取 → 和舊快照比較 → 回補歷史 → 算榜單 → 存檔。

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { mapLimit } from './github.mjs';
import { collectCreators, collectRepos, fetchHistory, recheckMissing } from './collect.mjs';
import { backfillFrom, createTimeline, dailySeries, members, MIN_GAIN, pickForHistory, rank } from './boards.mjs';
import { DAY, loadState, saveState } from './store.mjs';

const BOARD_SIZE = 100;

export async function runDaily({
  gh, stateDir, outFile, summaries = {},
  minStars = 1000, historyBudget = 1500, scoutFirst = true,
  now = Date.now, log = console.log,
}) {
  const minute = () => Math.floor(now() / 60_000) * 60_000;
  const toSnapshot = (at, repos) => ({ at, stars: new Map([...repos.values()].map((r) => [r.id, r.stars])) });
  const state = await loadState(stateDir);
  const last = state.snapshots.at(-1);
  if (last && last.at >= minute()) throw new Error('最新的快照比現在還新，請檢查系統時間');
  log(`已有 ${state.snapshots.length} 份快照${last ? `，最近一份是 ${new Date(last.at).toISOString()}` : '，這是第一次執行'}`);

  // 第一次執行沒有舊快照，看不出誰正在漲。先多抓一輪，用兩輪的差距當線索，決定要替誰回補歷史。
  const hints = [...state.snapshots];
  if (!last && scoutFirst) hints.push(toSnapshot(minute(), await collectRepos(gh, { minStars, log })));

  const at = minute();
  // 專案用搜尋額度、帳號用一般額度，可以同時進行。帳號抓失敗就沿用上次的，不影響專案快照。
  const [repos, creators] = await Promise.all([
    collectRepos(gh, { minStars, log }),
    collectCreators(gh, { size: BOARD_SIZE }).catch((e) => { log(`創作者抓取失敗，沿用上次的資料：${e.message}`); return null; }),
  ]);
  if (last) {
    const { missing, restored } = await recheckMissing(gh, repos, last.stars, { minStars, log });
    log(`上次有、這次沒看到的專案 ${missing} 個，確認後補回 ${restored} 個`);
    if (repos.size < last.stars.size * 0.95) throw new Error(`專案數從 ${last.stars.size} 掉到 ${repos.size}，不合理，放棄這次結果`);
  }

  const snapshots = [...state.snapshots, toSnapshot(at, repos)];
  const { backfill } = state;
  const starsAt = createTimeline({ snapshots, backfill });
  const rankNow = () => rank({ repos, starsAt, at, minStars, size: BOARD_SIZE });

  const wanted = pickForHistory({ repos, boards: rankNow(), starsAt, snapshots: hints, at, budget: historyBudget });
  let filled = 0;
  let failed = 0;
  await mapLimit(wanted, 6, async (repo) => {
    if (failed >= 15 && failed > filled) return; // 這個 API 今天有問題，別再一個一個重試拖住整個流程
    try {
      const weeks = await fetchHistory(gh, repo);
      if (!Array.isArray(weeks)) { failed++; return; }
      const absent = last && !last.stars.has(repo.id) ? { at: last.at, below: minStars } : null;
      backfill.set(repo.id, backfillFrom({ weeks, stars: repo.stars, at, fetchedAt: now(), created: Date.parse(repo.created), absent }));
      filled++;
    } catch (e) {
      failed++;
      log(`略過 ${repo.owner}/${repo.name} 的歷史：${e.message}`);
    }
  });
  log(`回補 ${filled} 個專案的歷史${failed ? `，${failed} 個失敗` : ''}`);

  const ranked = rankNow();
  const boards = toOutput({ ranked, repos, creators, state, starsAt, snapshots, at, minStars, summaries });
  await saveState(stateDir, { at, repos, creators, backfill, boards });
  if (outFile) {
    await mkdir(dirname(outFile), { recursive: true });
    await writeFile(outFile, JSON.stringify(boards));
  }
  return { boards, filled, failed };
}

function toOutput({ ranked, repos, creators, state, starsAt, snapshots, at, minStars, summaries }) {
  const nameOf = (r) => `${r.owner}/${r.name}`;
  const names = (periods) => Object.fromEntries(Object.entries(periods).map(([k, list]) => [k, list.map(nameOf)]));
  const taipei = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date(at));

  const listed = {};
  for (const r of members(ranked)) {
    const { id, created, pushed, ...rest } = r;
    const days = dailySeries(starsAt, id, at);
    listed[nameOf(r)] = {
      ...rest,
      zh: summaries[nameOf(r)] || null,
      created: created.slice(0, 10),
      pushed: pushed.slice(0, 10),
      ...(days.some((n) => n !== null) ? { days } : {}),
    };
  }

  // 第一天或漏跑之後，「一天前」附近沒有快照，昨日的數字是推算的
  const estimated = !state.snapshots.some((s) => Math.abs(s.at - (at - DAY)) < DAY / 6);
  return {
    updatedAt: new Date(at).toISOString(),
    dayEnd: new Date(Date.parse(taipei) - DAY).toISOString().slice(0, 10),
    minStars,
    minGain: MIN_GAIN,
    tracked: repos.size,
    covered: ranked.covered,
    since: new Date(snapshots[0].at).toISOString(), // 最早的快照，頁面用它判斷哪些榜單已經涵蓋全部專案
    estimated,
    repos: listed,
    gain: names(ranked.gain),
    climb: names(ranked.climb),
    total: ranked.total.map(nameOf),
    creators: creators ? withGrowth(creators, state.creators, at) : state.boards?.creators ?? { people: [], orgs: [] },
  };
}

// 追蹤者增加多少：跟 30 天內最早的一份紀錄比，所以剛上線幾天也有數字可看
function withGrowth(creators, past, at) {
  return Object.fromEntries(Object.entries(creators).map(([kind, list]) => [kind, list.map((c) => {
    const old = past.find((p) => p.at >= at - 30.5 * DAY && p.followers.has(`${kind}:${c.id}`));
    const days = old ? Math.round((at - old.at) / DAY) : 0;
    return days ? { ...c, grew: { days, n: c.followers - old.followers.get(`${kind}:${c.id}`) } } : c;
  })]));
}
