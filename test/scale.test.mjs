import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadState } from '../scripts/lib/store.mjs';
import { createFakeGitHub } from './fake-github.mjs';
import { compare, run, START, withState } from './helpers.mjs';

// 小規模測試看不出這裡的問題：能回補歷史的專案只佔全站 2%，挑錯人榜單就會大半是錯的。
test('全站規模的第一天：7 萬個專案全部抓到，昨日榜和 7 天榜大致正確', async () => withState(async (dir) => {
  const fake = createFakeGitHub({ count: 74_000, start: START });
  const { boards } = await run(fake, dir, { historyBudget: 700 });

  const at = Date.parse(boards.updatedAt);
  const { stars } = (await loadState(dir)).snapshots[0];
  const expected = fake.repos.filter((r) => fake.starsAt(r, at) >= 1000 && fake.starsAt(r, fake.now()) >= 1000);
  const lost = expected.filter((r) => !stars.has(r.id));
  assert.ok(expected.length > 65_000, `樣本只有 ${expected.length}`);
  assert.ok(lost.length <= expected.length * 0.0005, `漏了 ${lost.length} 個`);

  // 歷史 API 只有每天的總數，一天之內假設速度平均。正在退燒的專案會因此高估幾個百分點，
  // 期間越短影響越大。第二天起昨日榜改用自己的快照，就沒有這個誤差。
  for (const [period, tolerance] of [['1d', 0.1], ['7d', 0.05]]) for (const by of ['gain', 'rate']) {
    const { overlap, typical } = compare(boards, fake, period, by);
    assert.ok(overlap >= 0.9, `${period} ${by} 只對 ${overlap}`);
    assert.ok(typical < tolerance, `${period} ${by} 誤差 ${typical}`);
  }

  // 創作者的兩次搜尋和抓專案同時進行，可能剛好搶到最後一次額度，各容許被拒絕一次
  assert.ok(fake.hits.rejected <= 2, `撞到額度上限 ${fake.hits.rejected} 次`);
  assert.ok(fake.hits.search < (expected.length / 100) * 2 * 1.15, `用了 ${fake.hits.search} 次搜尋`);
  assert.ok(fake.now() - START < 60 * 60_000, `花了 ${(fake.now() - START) / 60_000} 分鐘`);
}));
