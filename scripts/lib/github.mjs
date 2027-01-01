// GitHub REST API 用戶端：負責額度、重試、逾時。沒有相依套件。
// fetch、sleep、now 可以換掉，測試時就能用模擬的 GitHub 和模擬的時鐘。

const MAX_TRIES = 6;
// 額度重置的那一秒 GitHub 仍然會拒絕，兩邊的時鐘也會差一兩秒，所以多等一下
const RESET_MARGIN = 3000;

export function createClient({
  token = '',
  base = 'https://api.github.com',
  fetch = globalThis.fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now,
  log = console.log,
} = {}) {
  const headers = {
    'User-Agent': 'github-hot',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2026-03-10',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  // 搜尋和一般請求的額度是分開計算的
  const pools = { search: { until: 0, used: 0 }, core: { until: 0, used: 0 } };

  function block(name, until) {
    const pool = pools[name];
    if (until <= pool.until) return;
    pool.until = until;
    const seconds = Math.round((until - now()) / 1000);
    if (seconds > 90) log(`${name === 'search' ? '搜尋' : '一般'}額度用完，等 ${seconds} 秒`);
  }

  // missing: true 時，專案或帳號已經不在就回傳 null，不當成錯誤。
  async function get(path, { missing = false } = {}) {
    const name = path.startsWith('/search/') ? 'search' : 'core';
    const pool = pools[name];
    for (let tries = 1; ; tries++) {
      while (now() < pool.until) await sleep(pool.until - now());
      pool.used++;

      let res, text;
      try {
        res = await fetch(base + path, { headers, signal: AbortSignal.timeout(60_000) });
        text = await res.text();
        if (res.ok) {
          const body = JSON.parse(text);
          noteQuota(name, res);
          return body;
        }
      } catch (e) {
        if (tries >= MAX_TRIES) throw new Error(`連線失敗：${path}`, { cause: e });
        await sleep(2 ** tries * 1000);
        continue;
      }

      noteQuota(name, res);
      if (missing && [404, 410, 451].includes(res.status)) return null;

      const spent = res.headers.get('x-ratelimit-remaining') === '0';
      const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
      const retryAfter = Number(res.headers.get('retry-after'));
      const limited = res.status === 429 || (res.status === 403 && (spent || retryAfter || /rate limit|abuse/i.test(text)));
      if (tries < MAX_TRIES && limited) {
        if (retryAfter) block(name, now() + retryAfter * 1000);
        // 時間到了還是被拒絕，代表時鐘差得比預期多，每次多等一倍
        else if (spent) block(name, Math.max(reset, tries > 1 ? now() : 0) + RESET_MARGIN * 2 ** (tries - 1));
        // 沒說原因，通常是「短時間太密集」，官方建議至少等一分鐘
        else block(name, now() + 60_000 * 2 ** (tries - 1));
        continue;
      }
      if (tries < MAX_TRIES && res.status >= 500) {
        await sleep(2 ** tries * 1000);
        continue;
      }
      throw new Error(`GitHub 回應 ${res.status}：${path} ${text.slice(0, 200)}`);
    }
  }

  function noteQuota(name, res) {
    const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
    if (res.headers.get('x-ratelimit-remaining') === '0' && reset) block(name, reset + RESET_MARGIN);
  }

  return { get, used: () => ({ search: pools.search.used, core: pools.core.used }) };
}

// 同時最多跑 limit 個，結果維持原本順序
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }));
  return results;
}
