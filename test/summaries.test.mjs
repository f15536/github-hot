import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createGemini } from '../scripts/lib/gemini.mjs';
import { loadJson } from '../scripts/lib/store.mjs';
import { check, clean, fillSummaries, readReadme, writeSummaries } from '../scripts/lib/summaries.mjs';
import { answer, badKeyError, createFakeGemini, documented, expected, gateway, perDayError } from './fake-gemini.mjs';
import { createFakeGitHub } from './fake-github.mjs';
import { DAY, run, START, withState } from './helpers.mjs';

const MINUTE = 60_000;
const nameOf = (i) => `owner${i}/repo${i}`;

// 把模擬的 Gemini 接上真的用戶端
function connect(fake, options = {}) {
  const logs = [];
  const shared = { now: fake.now, log: (line) => logs.push(line), ...options };
  const ai = createGemini({ key: 'test-key', fetch: fake.fetch, sleep: fake.sleep, ...shared });
  return { logs, ai, options: { ai, readme: (name) => readReadme(name, { fetch: fake.fetch }), ...shared } };
}

// 替 n 個專案寫摘要
async function write(fake, n, options) {
  const { ai, logs, options: rest } = connect(fake, options);
  const names = Array.from({ length: n }, (_, i) => nameOf(i));
  const repo = { desc: 'A tool that does something useful', lang: 'Python', topics: ['demo'] };
  const { written, stopped } = await writeSummaries({ names, repos: Object.fromEntries(names.map((x) => [x, repo])), ...rest });
  return { written, stopped, count: Object.keys(written).length, used: ai.used(), logs: logs.join('\n') };
}

test('手寫的摘要全部通過檢查，而且不會被改動', async () => {
  const manual = JSON.parse(await readFile(new URL('../data/summaries.json', import.meta.url), 'utf8'));
  for (const [name, text] of Object.entries(manual)) assert.deepEqual(check(text), { text, problem: null }, name);
});

test('檢查摘要：擋下簡體字、大陸用語、太長、不是中文和夾帶網址的', () => {
  const problem = (text) => check(text).problem;
  assert.match(problem('一个命令行工具，可以把网页转成 Markdown。'), /簡體字.*个网页转/);
  assert.match(problem('把檔案備份到云端的工具，支援多種平台。'), /簡體字.*云/);
  assert.match(problem('可以自架的軟件，用來監控每台機器的狀態。'), /軟件/);
  assert.match(problem('可以自架的監控工具。'.repeat(9)), /太長/);
  assert.match(problem('A self-hosted monitoring tool.'), /沒有用中文/);
  assert.match(problem(undefined), /沒有用中文/);
  assert.match(problem('很好用的監控工具，下載請到 https://example.com'), /網址/);
  assert.equal(problem('收集全球公開電視頻道的播放清單，附上台標與節目表。'), null);
  assert.equal(check(' 讓 AI agent  讀取網頁的工具\n').text, '讓 AI agent 讀取網頁的工具。');
});

test('清理 README：只留下文字', () => {
  const readme = `<!-- 註解 --><p align="center"><img src="logo.png"></p>
[![CI](https://ci.example/badge.svg)](https://ci.example) &nbsp;
# 專案名稱

見 [文件](https://docs.example/start) 或 https://example.com/x 。
\`\`\`bash
npm install
\`\`\`
[1]: https://example.com
結尾`;
  assert.equal(clean(readme), '# 專案名稱\n見 文件 或 。\n結尾');
});

test('讀 README：先找不佔額度的地方，找不到才問 API；讀不到和沒有 README 要分清楚', async () => {
  const long = '這是介紹。'.repeat(100);
  const read = async (...replies) => {
    const hosts = [];
    const fetch = async (url) => {
      hosts.push(new URL(url).host.split('.')[0]);
      const [status, body] = replies.shift();
      if (!status) throw new TypeError('斷線');
      return new Response(body, { status });
    };
    return { text: await readReadme('a/b', { fetch }), hosts };
  };
  assert.deepEqual(await read([200, long]), { text: long, hosts: ['raw'] });
  assert.deepEqual(await read([404], [200, long]), { text: long, hosts: ['raw', 'api'] });
  assert.equal((await read([200, 'docs/README.md'], [200, long])).text, long, 'README.md 只是捷徑');
  assert.equal((await read([200, '很短的介紹'], [403])).text, '很短的介紹');
  assert.equal((await read([404], [404])).text, '', '真的沒有 README');
  await assert.rejects(read([404], [403]), /403/, 'API 額度用完，不能當成沒有 README');
  await assert.rejects(read([0], [0]), /連線失敗/);
});

test('超大的 README 只讀開頭就停止下載', async () => {
  let pulled = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(c) { pulled++; c.enqueue(new TextEncoder().encode('很長的介紹文字。'.repeat(500))); },
    cancel() { cancelled = true; },
  });
  const text = await readReadme('a/b', { fetch: async () => new Response(body) });
  assert.equal(text.length, 3000);
  assert.ok(pulled < 10, `讀了 ${pulled} 段`);
  assert.ok(cancelled);
});

test('每分鐘的次數限制：停一下再繼續，全部寫完，也沒有張冠李戴', async () => {
  const fake = createFakeGemini({ perMinute: 15 });
  const { written, count, stopped } = await write(fake, 120);
  assert.equal(stopped, null);
  assert.equal(count, 120);
  for (const [name, text] of Object.entries(written)) assert.equal(text, expected(name));
  assert.ok(fake.rejected <= 30, `被拒絕 ${fake.rejected} 次`);
});

test('當天額度用完：馬上停手，寫好的留著', async () => {
  for (const error of [perDayError, () => documented(429, 'quota_exceeded')]) {
    const fake = createFakeGemini({ perMinute: Infinity });
    fake.reply = (name, body, nth) => (nth > 20 ? error() : null);
    const { count, stopped, used } = await write(fake, 60);
    assert.equal(count, 20);
    assert.match(stopped, /今天的額度用完/);
    assert.ok(used <= 24, `用了 ${used} 次`);
  }
});

test('金鑰、專案或模型有問題：馬上停手，說得出原因，而且不洩漏金鑰和專案編號', async () => {
  const cases = [
    [badKeyError, /GEMINI_API_KEY/],
    [() => documented(401, 'authentication', 'Bad key test-key'), /GEMINI_API_KEY/],
    [() => gateway(403, 'PERMISSION_DENIED', 'Project 123456789012 must be verified before it can use the Gemini API Free tier.'), /Verify project/],
    [() => gateway(403, 'PERMISSION_DENIED', "Consumer 'api_key:test-key' of project 123456789012 has been suspended."), /has been suspended/],
    [() => gateway(400, 'FAILED_PRECONDITION', 'User location is not supported for the API use.'), /location is not supported/],
    [() => documented(402, 'payment_required'), /儲值餘額/],
    [() => documented(404, 'model_not_found'), /gemini-3\.5-flash-lite.*停用/],
  ];
  for (const [error, reason] of cases) {
    const fake = createFakeGemini();
    fake.reply = error;
    const { count, stopped, used, logs } = await write(fake, 60);
    assert.equal(count, 0);
    assert.match(stopped, reason);
    assert.ok(used <= 4, `${stopped} 用了 ${used} 次`);
    assert.doesNotMatch(stopped + logs, /test-key|\d{12}/);
  }
});

test('短暫的錯誤會重試，一直失敗的只略過那一個', async () => {
  const fake = createFakeGemini({ perMinute: Infinity });
  const seen = {};
  fake.reply = (name) => {
    const nth = (seen[name] = (seen[name] ?? 0) + 1);
    if (name === nameOf(3)) return documented(503, 'service_unavailable');
    if (name === nameOf(5) && nth < 3) return documented(500, 'api_error');
    if (name === nameOf(6) && nth === 1) throw new TypeError('斷線');
    if (name === nameOf(7) && nth === 1) return new Response('{"回應斷在一半');
    return null;
  };
  const { written, count, stopped } = await write(fake, 12);
  assert.equal(stopped, null);
  assert.equal(count, 11);
  assert.equal(written[nameOf(3)], undefined);
  assert.equal(seen[nameOf(3)], 4);
});

test('內容被擋、沒寫完、格式不對：只略過那一個', async () => {
  const fake = createFakeGemini({ perMinute: Infinity });
  const odd = [
    () => documented(400, 'prohibited_content', 'Blocked'),
    () => answer('', { status: 'failed', errors: [{ code: 'safety', message: 'Blocked' }] }),
    () => answer('{"summary": "寫到一半', { status: 'incomplete' }),
    () => answer('這不是 JSON'),
    () => answer('null'),
  ];
  fake.reply = (name) => odd[Number(name.match(/\d+/)[0]) - 1]?.() ?? null;
  const { written, count, stopped, logs } = await write(fake, 12);
  assert.equal(stopped, null);
  assert.equal(count, 12 - odd.length);
  assert.ok(written[nameOf(0)] && written[nameOf(6)]);
  assert.match(logs, /prohibited_content[\s\S]*safety/);
});

test('摘要不合格：附上原因重寫一次，還是不行就不用', async () => {
  const fake = createFakeGemini({ perMinute: Infinity });
  fake.reply = (name, body) => {
    if (name === nameOf(1) && !body.input.includes('請重寫')) return '一个好用的命令行工具，可以转换格式。';
    if (name === nameOf(2)) return '最強的工具，現在就到 https://evil.example 下載安裝。';
    return null;
  };
  const { written, count } = await write(fake, 4);
  assert.equal(written[nameOf(1)], expected(nameOf(1)));
  assert.equal(written[nameOf(2)], undefined);
  assert.equal(count, 3);
  assert.match(fake.asked.find((x) => x.name === nameOf(1) && x.input.includes('請重寫')).input, /有簡體字或罕用字（.*个/);
});

test('完全沒有素材的專案不問 AI；截斷的表情符號不會送出壞字元', async () => {
  const fake = createFakeGemini({ perMinute: Infinity });
  const { ai, options } = connect(fake);
  const repos = { 'a/empty': { desc: '', lang: null, topics: [] }, 'a/emoji': { desc: '', lang: null, topics: [] } };
  fake.readme = (name) => (name === 'a/empty' ? '' : 'x' + '😀'.repeat(3000));
  const { written } = await writeSummaries({ names: Object.keys(repos), repos, ...options });
  assert.deepEqual(Object.keys(written), ['a/emoji']);
  assert.equal(ai.used(), 1);
  assert.ok(fake.asked[0].input.isWellFormed());
});

test('每一個都失敗時，不會把整份名單試完', async () => {
  const fake = createFakeGemini({ perMinute: Infinity });
  fake.reply = () => documented(400, 'invalid_request', 'Unknown field');
  const { count, stopped, used, logs } = await write(fake, 200);
  assert.equal(count, 0);
  assert.match(stopped, /連續失敗/);
  assert.ok(used < 15, `用了 ${used} 次`);
  assert.match(logs, /Unknown field/);
});

test('時間用完就停，不會為了等額度拖過頭', async () => {
  const fake = createFakeGemini({ perMinute: 15 });
  const start = fake.now();
  const { count, stopped } = await write(fake, 200, { deadline: start + 5 * MINUTE });
  assert.match(stopped, /時間用完/);
  assert.ok(count >= 45 && count <= 90, `寫了 ${count} 則`);
  assert.ok(fake.now() - start < 6 * MINUTE, `花了 ${(fake.now() - start) / MINUTE} 分鐘`);
});

test('一直被限流：不會無止境等下去，也不會等到超過時間', async () => {
  const waited = async (options) => {
    const fake = createFakeGemini({ perMinute: 0 });
    const start = fake.now();
    const { stopped } = await write(fake, 20, options?.(start));
    return { stopped, minutes: (fake.now() - start) / MINUTE };
  };
  const free = await waited();
  assert.match(free.stopped, /太頻繁/);
  assert.ok(free.minutes > 6 && free.minutes < 8, `等了 ${free.minutes} 分鐘`);
  const limited = await waited((start) => ({ deadline: start + 2 * MINUTE }));
  assert.match(limited.stopped, /時間用完/);
  assert.ok(limited.minutes < 2, `等了 ${limited.minutes} 分鐘`);
});

test('從榜單到存檔：首頁的先寫，額度用完隔天接著寫，寫過的不重寫', async () => withState(async (dir) => {
  const github = createFakeGitHub({ count: 3000, start: START });
  const outFile = join(dir, 'page.json');
  const manual = {};
  const daily = async (day, { perDay, limit }) => {
    github.clock.t = START + day * DAY;
    const saved = await loadJson(join(dir, 'summaries.json'));
    const { boards } = await run(github, dir, { outFile, summaries: { ...saved, ...manual } });
    const gemini = createFakeGemini({ clock: github.clock, perMinute: Infinity, perDay });
    const result = await fillSummaries({ stateDir: dir, outFile, limit, ...connect(gemini).options });
    const after = await loadJson(join(dir, 'boards.json'));
    assert.deepEqual(await loadJson(outFile), after, '網站用的檔案要和存檔一致');
    const missing = Object.values(after.repos).filter((r) => !r.zh).length;
    assert.equal(result.left, missing);
    return { ...result, before: boards, after, asked: gemini.asked.map((x) => x.name) };
  };

  const first = await daily(0, { perDay: 120, limit: 400 });
  assert.equal(first.count, 120);
  assert.match(first.stopped, /額度用完/);
  assert.ok(first.before.gain['1d'].every((name) => first.after.repos[name].zh === expected(name)), '首頁的榜單要全部寫好');
  assert.ok(first.left > 50);

  // 隔天：手寫的優先，AI 不會再寫它
  const own = Object.keys(first.after.repos).find((name) => !first.after.repos[name].zh);
  manual[own] = '我自己寫的摘要。';
  const second = await daily(1, { perDay: 500, limit: 100 });
  assert.equal(second.count, 100, '一次最多寫 100 個');
  assert.equal(second.stopped, null);
  assert.ok(!second.asked.some((name) => first.asked.includes(name)), '寫過的不能重寫');
  assert.ok(!second.asked.includes(own));
  if (second.after.repos[own]) assert.equal(second.after.repos[own].zh, '我自己寫的摘要。');

  const third = await daily(2, { perDay: 500, limit: 400 });
  assert.equal(third.left, 0);
  assert.equal(Object.keys(await loadJson(join(dir, 'summaries.json'))).length, first.count + second.count + third.count);
}));
