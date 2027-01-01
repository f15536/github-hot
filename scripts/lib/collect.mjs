// 從 GitHub 抓資料：所有達到門檻的專案、追蹤者最多的帳號、單一專案的歷史。

import { mapLimit } from './github.mjs';

const PAGE = 100;
const CAP = 1000; // 搜尋 API 每組條件最多只給 1,000 筆
const TARGET = 880; // 每段抓到的目標筆數，留一點空間給抓取途中的變動

function toRepo(r) {
  return {
    id: r.id,
    owner: r.owner.login,
    name: r.name,
    desc: (r.description || '').trim(),
    lang: r.language || null,
    topics: (r.topics || []).slice(0, 8),
    stars: r.stargazers_count,
    forks: r.forks_count,
    issues: r.open_issues_count,
    license: r.license && r.license.spdx_id !== 'NOASSERTION' ? r.license.spdx_id : null,
    created: r.created_at,
    pushed: r.pushed_at,
  };
}

// 專案有好幾萬個，一次搜尋只拿得到 1,000 筆，所以依 star 數切成很多小段。
// 每段寬度看上一段的密度決定：低 star 的專案很擠，段就窄；越往上越寬。
//
// 由低往高抓是刻意的：抓取要花二十幾分鐘，途中變多 star 的專案會往「還沒抓的那一側」移動，
// 頂多重複看到，不會漏掉。重複時以後看到的為準。
export async function collectRepos(gh, { minStars, log = () => {} }) {
  const found = new Map();

  async function page(stars, number) {
    const q = encodeURIComponent(`stars:${stars} fork:true`);
    for (let tries = 1; ; tries++) {
      const body = await gh.get(`/search/repositories?q=${q}&sort=stars&order=desc&per_page=${PAGE}&page=${number}`);
      // GitHub 查太久會提早回傳不完整的結果，重問通常就好了
      if (!body.incomplete_results || tries === 4) return body;
    }
  }
  const add = (items) => { for (const r of items) found.set(r.id, toRepo(r)); };

  const all = await page(`>=${minStars}`, 1);
  const total = all.total_count;
  const top = all.items[0]?.stargazers_count ?? 0;
  let lo = minStars;
  let width = 12;
  let done = 0;
  let open = total <= CAP;

  for (;;) {
    const first = await page(open ? `>=${lo}` : `${lo}..${lo + width - 1}`, 1);
    const count = first.total_count;
    if (count > CAP) {
      if (open) open = false;
      else if (width === 1) throw new Error(`光是 ${lo} 顆 star 就有 ${count} 個專案，沒辦法再切細，請提高門檻`);
      else width = Math.max(1, Math.floor((width * TARGET) / count));
      continue;
    }
    add(first.items);
    for (let p = 2; p <= Math.ceil(count / PAGE); p++) add((await page(open ? `>=${lo}` : `${lo}..${lo + width - 1}`, p)).items);
    if (open) break;

    lo += width;
    done += count;
    width = count ? Math.max(1, Math.round((width * TARGET) / count)) : width * 4;
    open = total - done <= TARGET || lo > top; // 剩下的一次抓完
    log(`已抓 ${found.size} / ${total}，下一段從 ${lo} 顆開始`);
  }

  if (found.size < total * 0.98) throw new Error(`應該有 ${total} 個專案，只抓到 ${found.size} 個，放棄這次結果`);
  return found;
}

// 上次有、這次沒看到的專案：可能掉到門檻以下、被刪除，或只是翻頁時漏掉。逐一確認。
export async function recheckMissing(gh, found, previous, { minStars, limit = 500, log = () => {} }) {
  const missing = [...previous].filter(([id]) => !found.has(id)).sort((a, b) => b[1] - a[1]);
  if (missing.length > limit) log(`有 ${missing.length} 個專案沒看到，只確認 star 最多的 ${limit} 個`);
  let restored = 0;
  await mapLimit(missing.slice(0, limit), 6, async ([id]) => {
    const r = await gh.get(`/repositories/${id}`, { missing: true });
    if (r && !r.private && r.stargazers_count >= minStars) { found.set(id, toRepo(r)); restored++; }
  });
  return { missing: missing.length, restored };
}

export async function collectCreators(gh, { size = 100 } = {}) {
  const creators = {};
  for (const [key, type] of [['people', 'user'], ['orgs', 'org']]) {
    const q = encodeURIComponent(`type:${type} followers:>=1000`);
    const { items } = await gh.get(`/search/users?q=${q}&sort=followers&order=desc&per_page=${size}`);
    // 搜尋結果沒有追蹤者人數，要逐一查
    const users = await mapLimit(items, 6, ({ login }) => gh.get(`/users/${encodeURIComponent(login)}`, { missing: true }));
    creators[key] = users.filter(Boolean).map((u) => ({
      login: u.login,
      id: u.id,
      name: u.name || u.login,
      bio: (u.bio || '').replace(/\s+/g, ' ').trim(),
      followers: u.followers,
      repos: u.public_repos,
      location: u.location || null,
      since: u.created_at.slice(0, 10),
    })).sort((a, b) => b.followers - a.followers);
  }
  return creators;
}

// 最近六週每天新增的 star，足夠往回推 30 天
export const fetchHistory = (gh, repo) =>
  gh.get(`/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/stargazers/history?per_page=6`, { missing: true });
