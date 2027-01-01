// 模擬的 GitHub：幾千到幾萬個專案，star 數會隨模擬時鐘持續變動，
// 而且遵守真的 API 的規則（每組搜尋最多 1,000 筆、每分鐘 30 次、每小時 1,000 次）。
// 測試因此知道「正確答案」，可以拿來和流程算出的榜單比對。

const DAY = 86_400_000;
const HOUR = 3_600_000;

export function createFakeGitHub({ count, start, days = 80, seed = 7, minStars = 1000 }) {
  let s = seed;
  const rnd = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
  const origin = start - 40 * DAY; // 模擬資料從開始日的 40 天前就存在，歷史 API 才有東西可回

  const repos = Array.from({ length: count }, (_, i) => {
    const small = rnd() < 0.08; // 一部分還在門檻以下，之後會跨過去
    const base = small ? minStars * (0.6 + rnd() * 0.4) : minStars * Math.max(rnd(), 1e-4) ** (-1 / 1.35);
    const isNew = rnd() < 0.02;
    const born = isNew ? origin + rnd() * 60 * DAY : origin - (30 + rnd() * 3000) * DAY;
    const pace = base * 0.0009 * Math.exp((rnd() - 0.5) * 2.4);
    const spike = rnd() < 0.03 ? { day: rnd() * (days - 5), size: 200 + rnd() ** 3 * 6000 } : null;
    const sum = new Float64Array(days + 1);
    for (let d = 0; d < days; d++) {
      let rate = pace * (0.7 + rnd() * 0.6) - (rnd() < 0.1 ? 1 : 0);
      if (spike && d >= spike.day) rate += spike.size * Math.exp(-(d - spike.day) / 4);
      sum[d + 1] = sum[d] + rate;
    }
    return { id: 1000 + i * 3, owner: { login: `owner${i % 997}` }, name: `repo-${i}`, base: isNew ? 0 : base, born, sum, gone: Infinity };
  });
  const byId = new Map(repos.map((r) => [r.id, r]));
  const byName = new Map(repos.map((r) => [`${r.owner.login}/${r.name}`, r]));

  function starsAt(r, t) {
    if (t < r.born) return 0;
    const grown = (x) => {
      const d = Math.min(days - 1e-6, Math.max(0, (x - origin) / DAY));
      const i = Math.floor(d);
      return r.sum[i] + (r.sum[i + 1] - r.sum[i]) * (d - i);
    };
    return Math.max(0, Math.floor(r.base + grown(t) - (r.born > origin ? grown(r.born) : 0)));
  }

  const accounts = ['user', 'org'].flatMap((type) => Array.from({ length: 130 }, (_, i) => ({
    type, login: `${type}-${i}`, id: (type === 'org' ? 9_000_000 : 8_000_000) + i, base: 300_000 / (i + 1) + 1000, pace: 40 / (i + 1),
  })));

  const clock = { t: start };
  const fake = {
    clock, repos, starsAt,
    hits: { search: 0, core: 0, rejected: 0 },
    fail: () => null, // 測試可以換掉，讓特定路徑回傳錯誤碼
    now: () => clock.t,
    sleep: async (ms) => { clock.t += ms; },
    truth(t, period) {
      return repos.filter((r) => t < r.gone && starsAt(r, t) >= minStars)
        .map((r) => { const from = starsAt(r, t - period * DAY); const gain = starsAt(r, t) - from; return { name: `${r.owner.login}/${r.name}`, gain, rate: gain / Math.max(from, minStars) }; });
    },
  };

  // 額度視窗，單位是秒
  const windows = { search: { limit: 30, span: 60, until: 0, left: 0 }, core: { limit: 1000, span: 3600, until: 0, left: 0 } };

  const item = (r) => ({
    id: r.id, owner: r.owner, name: r.name, full_name: `${r.owner.login}/${r.name}`, private: false, description: `說明 ${r.name}`,
    language: 'Python', topics: ['demo'], stargazers_count: starsAt(r, clock.t), forks_count: 1, open_issues_count: 2, license: null,
    created_at: new Date(r.born).toISOString(), pushed_at: new Date(clock.t).toISOString(),
  });

  function route(url) {
    const { pathname, searchParams: q } = url;
    const page = Number(q.get('page') || 1);
    const per = Number(q.get('per_page') || 30);

    if (pathname === '/search/repositories') {
      if (page * per > 1000) return [422, { message: 'Only the first 1000 search results are available' }];
      const m = q.get('q').match(/^stars:(?:>=(\d+)|(\d+)\.\.(\d+)) fork:true$/);
      if (!m) return [422, { message: `看不懂的查詢 ${q.get('q')}` }];
      const lo = Number(m[1] ?? m[2]);
      const hi = m[3] ? Number(m[3]) : Infinity;
      const hit = [];
      for (const r of repos) { if (clock.t >= r.gone) continue; const n = starsAt(r, clock.t); if (n >= lo && n <= hi) hit.push([n, r]); }
      hit.sort((a, b) => b[0] - a[0] || a[1].id - b[1].id);
      return [200, { total_count: hit.length, incomplete_results: false, items: hit.slice((page - 1) * per, page * per).map(([, r]) => item(r)) }];
    }
    if (pathname === '/search/users') {
      const type = q.get('q').match(/type:(\w+)/)[1];
      const list = accounts.filter((a) => a.type === type);
      return [200, { total_count: list.length, items: list.slice(0, per).map((a) => ({ login: a.login })) }];
    }
    let m = pathname.match(/^\/users\/(.+)$/);
    if (m) {
      const a = accounts.find((x) => x.login === m[1]);
      return [200, { login: a.login, id: a.id, name: null, bio: null, followers: Math.floor(a.base + (a.pace * (clock.t - start)) / DAY), public_repos: 3, location: null, created_at: '2015-01-01T00:00:00Z' }];
    }
    m = pathname.match(/^\/repositories\/(\d+)$/);
    if (m) { const r = byId.get(Number(m[1])); return r && clock.t < r.gone ? [200, item(r)] : [404, { message: 'Not Found' }]; }
    m = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/stargazers\/history$/);
    if (m) {
      const r = byName.get(`${m[1]}/${m[2]}`);
      if (!r || clock.t >= r.gone) return [404, { message: 'Not Found' }];
      // 統計日從太平洋時間午夜開始（測試期間在冬季，固定是 UTC-8）
      const today = Math.floor((clock.t - 8 * HOUR) / DAY) * DAY;
      const sunday = today - new Date(today).getUTCDay() * DAY;
      return [200, Array.from({ length: per }, (_, w) => {
        const week = sunday - w * 7 * DAY;
        const daily = Array.from({ length: 7 }, (_, i) => {
          const from = week + i * DAY + 8 * HOUR;
          return from > clock.t ? 0 : Math.max(0, starsAt(r, Math.min(from + DAY, clock.t)) - starsAt(r, from));
        });
        return { week: week / 1000, total: daily.reduce((a, b) => a + b, 0), days: daily };
      })];
    }
    return [404, { message: 'Not Found' }];
  }

  fake.fetch = async (input) => {
    const url = new URL(input);
    const pool = url.pathname.startsWith('/search/') ? 'search' : 'core';
    const w = windows[pool];
    clock.t += pool === 'search' ? 2000 : 50;
    // 照實測的行為：GitHub 的時鐘比本機慢一點，而且重置的那一秒仍然會拒絕
    const second = Math.floor((clock.t - 1700) / 1000);
    if (second > w.until) { w.until = second + w.span; w.left = w.limit; }
    const reply = (status, body, extra = {}) => new Response(JSON.stringify(body), {
      status, headers: { 'x-ratelimit-remaining': String(w.left), 'x-ratelimit-reset': String(w.until), ...extra },
    });
    if (w.left === 0) { fake.hits.rejected++; return reply(403, { message: 'API rate limit exceeded' }); }
    w.left--;
    fake.hits[pool]++;
    const broken = fake.fail(url.pathname, url);
    if (broken) return reply(broken, { message: '測試用的錯誤' });
    return reply(...route(url));
  };
  return fake;
}
