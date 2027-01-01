import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createFakeGitHub } from './fake-github.mjs';
import { compare, DAY, run, START, withState } from './helpers.mjs';

test('連續跑 36 天，含一次漏跑和每天不同的延遲，榜單和正確答案一致', async () => withState(async (dir) => {
  const fake = createFakeGitHub({ count: 4000, start: START });
  let boards;
  for (let day = 0; day < 36; day++) {
    if (day === 20) continue; // 漏跑一天
    fake.clock.t = START + day * DAY + ((day * 37) % 90) * 60_000; // 延遲 0 到 90 分鐘
    ({ boards } = await run(fake, dir));
    if (day === 0) assert.equal(boards.estimated, true, '第一天的昨日榜是推算的');
    if (day === 1) assert.equal(boards.estimated, false);
    if (day === 1) assert.ok(boards.covered['1d'] / boards.tracked > 0.98, '第二天起昨日榜就該涵蓋幾乎全部專案');
    if (day === 21) assert.equal(boards.estimated, true, '漏跑後要標示昨日榜是推算的');
    if (day === 22) assert.equal(boards.estimated, false);
  }

  for (const p of ['1d', '7d', '30d']) {
    assert.ok(boards.covered[p] / boards.tracked > 0.99, `${p} 涵蓋率 ${boards.covered[p] / boards.tracked}`);
    for (const by of ['gain', 'rate']) {
      const { overlap, typical } = compare(boards, fake, p, by);
      assert.ok(overlap >= 0.97, `${p} ${by} 只對 ${overlap}`);
      assert.ok(typical < 0.03, `${p} ${by} 誤差 ${typical}`);
    }
  }
  assert.ok((await readdir(join(dir, 'snapshots'))).length <= 36, '舊快照要清掉');
  assert.equal(boards.creators.people.length, 100);
  assert.equal(boards.creators.people[0].grew.days, 30);
  for (const name of [...boards.gain['30d'], ...boards.total]) assert.equal(boards.repos[name].days.length, 30);
}));

test('抓取途中出錯：結束並保留舊資料', async () => withState(async (dir) => {
  const fake = createFakeGitHub({ count: 3000, start: START });
  await run(fake, dir);
  const files = await readdir(join(dir, 'snapshots'));
  fake.clock.t = START + DAY;
  fake.fail = (path, url) => (path === '/search/repositories' && url.searchParams.get('page') === '5' ? 500 : null);
  await assert.rejects(run(fake, dir), /500/);
  assert.deepEqual(await readdir(join(dir, 'snapshots')), files);
}));

test('專案數突然少很多：不存檔', async () => withState(async (dir) => {
  const fake = createFakeGitHub({ count: 3000, start: START });
  await run(fake, dir);
  fake.clock.t = START + DAY;
  for (const r of fake.repos.slice(0, 600)) r.gone = 0;
  await assert.rejects(run(fake, dir), /不合理/);
  assert.equal((await readdir(join(dir, 'snapshots'))).length, 1);
}));

test('多年的小專案一天內爆紅、剛跨過門檻：當天就出現在昨日榜', async () => withState(async (dir) => {
  const fake = createFakeGitHub({ count: 3000, start: START });
  const repo = fake.repos.find((r) => r.born < START - 900 * DAY && fake.starsAt(r, START) < 1000);
  repo.base = 300;
  repo.sum = repo.sum.map((_, day) => (day <= 40 ? 0 : 1500)); // 第 40 天就是 START
  await run(fake, dir);
  fake.clock.t = START + DAY;
  const { boards } = await run(fake, dir);
  const name = `${repo.owner.login}/${repo.name}`;
  assert.ok(boards.gain['1d'].includes(name));
  assert.ok(boards.climb['1d'].includes(name));
}));

test('在門檻邊緣忽上忽下的專案爆紅：增加量不會被攤到沒有紀錄的那幾天', async () => withState(async (dir) => {
  const fake = createFakeGitHub({ count: 3000, start: START });
  const repo = fake.repos.find((r) => r.born < START - 900 * DAY);
  repo.base = 1005; // 第 40 天（START）是 1,005 顆，接著三天掉到 990，第 44 天多了 1,500
  repo.sum = repo.sum.map((_, day) => (day <= 40 ? 0 : day <= 43 ? -15 : 1485));
  let boards;
  for (let day = 0; day <= 4; day++) {
    fake.clock.t = START + day * DAY;
    ({ boards } = await run(fake, dir));
  }
  const listed = boards.repos[`${repo.owner.login}/${repo.name}`];
  assert.ok(Math.abs(listed.days.at(-1) - 1500) < 60, `昨日算成 ${listed.days.at(-1)}`);
}));

test('專案改名、換擁有者：增加量不會斷掉', async () => withState(async (dir) => {
  const fake = createFakeGitHub({ count: 3000, start: START });
  const first = await run(fake, dir);
  const [owner, name] = first.boards.gain['7d'][0].split('/');
  const repo = fake.repos.find((r) => r.owner.login === owner && r.name === name);
  fake.clock.t = START + DAY;
  repo.owner = { login: 'new-home' };
  repo.name = 'renamed';
  const { boards } = await run(fake, dir);
  assert.ok(boards.gain['7d'].includes('new-home/renamed'));
  assert.ok(!boards.gain['7d'].includes(`${owner}/${name}`));
}));

test('歷史 API 或創作者抓取壞掉時，快照和榜單照樣產生', async () => withState(async (dir) => {
  const fake = createFakeGitHub({ count: 3000, start: START });
  const first = await run(fake, dir);
  fake.clock.t = START + DAY;
  fake.fail = (path) => (path.endsWith('/history') || path.startsWith('/users/') ? 503 : null);
  const { boards, failed } = await run(fake, dir);
  assert.ok(failed > 0 && failed < 60, `失敗 ${failed} 次後就該停手`);
  assert.ok(compare(boards, fake, '1d', 'gain').overlap >= 0.95);
  assert.deepEqual(boards.creators.people.map((c) => c.login), first.boards.creators.people.map((c) => c.login));
}));
