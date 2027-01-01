// GitHub 熱榜：讀 data/boards.json，畫出四個榜單。沒有建置步驟，也沒有相依套件。
// 專案名稱、說明、簡介都是別人寫的內容，一律以文字節點放進頁面，不當成 HTML。

const BOARDS = ['gain', 'climb', 'total', 'creators'];
const PERIODS = { '1d': 1, '7d': 7, '30d': 30 };
const PERIOD_WORD = { '7d': '最近 7 天', '30d': '最近 30 天' };
const TITLES = { gain: '新增榜', climb: '爬升榜', total: '總榜', creators: '創作者榜' };
const LANG_COLORS = {
  TypeScript: '#3178c6', JavaScript: '#f1e05a', Python: '#3572a5', Rust: '#dea584', Go: '#00add8', C: '#777777',
  'C++': '#f34b7d', 'C#': '#178600', Java: '#b07219', Shell: '#89e051', HTML: '#e34c26', Dart: '#00b4ab', Svelte: '#ff3e00',
  Markdown: '#083fa1', MDX: '#fcb32c', 'Jupyter Notebook': '#da5b0b', Batchfile: '#c1f12e', Swift: '#f05138', Kotlin: '#a97bff',
};

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const fmt = new Intl.NumberFormat('zh-TW');
const num = (n) => fmt.format(n);
const signedFmt = new Intl.NumberFormat('zh-TW', { signDisplay: 'exceptZero' });
const signed = (n) => signedFmt.format(n);
const sum = (a) => a.reduce((x, y) => x + y, 0);

let data = null;
let state = readUrl();
const rowCache = new Map();
const opened = new Set();

/* ---------- 小工具 ---------- */

function h(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'style') for (const [p, x] of Object.entries(v)) node.style.setProperty(p, x);
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...kids.flat().filter((x) => x != null && x !== false));
  return node;
}

const chevron = () => {
  const t = document.createElement('template');
  t.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9.500 6 6 6-6"/></svg>';
  return t.content.firstChild;
};

const repoUrl = (r) => `https://github.com/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}`;
const userUrl = (c) => `https://github.com/${encodeURIComponent(c.login)}`;
const avatarUrl = (c, size) => `https://avatars.githubusercontent.com/u/${c.id}?v=4&s=${size}`;
const outLink = (href, props, ...kids) => h('a', { href, target: '_blank', rel: 'noopener', ...props }, ...kids);

// 第 i 天（0 是 29 天前，29 是最後一天）的日期
function dayAt(i) {
  return new Date(Date.parse(data.dayEnd) - (29 - i) * 86400000);
}
const shortDay = (d) => `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
const longDay = (d) => `${d.getUTCMonth() + 1}\u00a0月\u00a0${d.getUTCDate()}\u00a0日`; // 不斷行的空格，日期才不會被拆成兩行
const weekday = (d) => '週' + '日一二三四五六'[d.getUTCDay()];
const taipeiDate = (t) => new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(t));

// 資料的最後一天剛好是台灣的昨天才寫「昨天」，否則寫出日期，避免說錯。
function lastDayWord() {
  if (taipeiDate(Date.now()) - Date.parse(data.dayEnd) === 86400000) return '昨天';
  return longDay(dayAt(29));
}
const periodWord = () => PERIOD_WORD[state.period] || lastDayWord();

/* ---------- 網址就是狀態：可以收藏、分享、按上一頁 ---------- */

function readUrl() {
  const p = new URLSearchParams(location.search);
  const pick = (key, allowed, fallback) => (allowed.includes(p.get(key)) ? p.get(key) : fallback);
  return {
    board: pick('board', BOARDS, 'gain'),
    period: pick('period', Object.keys(PERIODS), '1d'),
    kind: pick('kind', ['people', 'orgs'], 'people'),
    lang: p.get('lang') || '',
    topic: p.get('topic') || '',
    q: p.get('q') || '',
  };
}

function writeUrl(push) {
  const p = new URLSearchParams();
  const timed = state.board === 'gain' || state.board === 'climb';
  if (state.board !== 'gain') p.set('board', state.board);
  if (timed && state.period !== '1d') p.set('period', state.period);
  if (state.board === 'creators' && state.kind !== 'people') p.set('kind', state.kind);
  for (const key of ['lang', 'topic', 'q']) if (state[key]) p.set(key, state[key]);
  const url = location.pathname + (p.size ? `?${p}` : '');
  history[push ? 'pushState' : 'replaceState'](null, '', url);
}

/* ---------- 計算 ---------- */

function measure(repo) {
  const gain = sum(repo.days.slice(-PERIODS[state.period]));
  const from = Math.max(0, repo.stars - gain);
  return { gain, from, to: repo.stars, rate: gain / Math.max(from, data.minStars) };
}

function ranked() {
  if (state.board === 'creators') {
    return data.creators[state.kind].map((who, i) => ({ id: `${state.kind}:${who.login}`, rank: i + 1, who }));
  }
  const names = state.board === 'total' ? data.total : data[state.board][state.period];
  return names.map((name, i) => ({ id: `${state.board === 'total' ? 'total' : 'trend'}:${name}`, rank: i + 1, repo: data.repos[name] }));
}

function matches(item) {
  const q = state.q.trim().toLowerCase();
  const { repo, who } = item;
  if (who) return !q || [who.login, who.name, who.bio].join(' ').toLowerCase().includes(q);
  if (state.lang && repo.lang !== state.lang) return false;
  if (state.topic && !repo.topics.includes(state.topic)) return false;
  return !q || [repo.owner, '/', repo.name, ' ', repo.zh, ' ', repo.desc, ' ', repo.lang, ' ', repo.topics.join(' ')].join('').toLowerCase().includes(q);
}

const filtering = () => Boolean(state.q.trim() || (state.board !== 'creators' && (state.lang || state.topic)));

/* ---------- 走勢圖 ---------- */

// 沒有資料的日子是 null；取消 star 的人比較多時是負數
const daySpoken = (n) => (n === null ? '沒有資料' : n < 0 ? `少了 ${num(-n)} 顆 star` : `新增 ${num(n)} 顆 star`);

function setDays(chart, days) {
  const max = Math.max(1, ...days);
  chart.days = days;
  for (const layer of chart.querySelectorAll('.layer')) {
    [...layer.children].forEach((bar, i) => bar.style.setProperty('--h', days[i] === null ? 0 : Math.max(days[i] / max, .008).toFixed(4)));
  }
  const known = days.filter((n) => n !== null).length;
  chart.setAttribute('aria-valuetext', `最近 ${known} 天共${daySpoken(sum(days))}。用左右方向鍵查看每一天。`);
}

function makeChart(days) {
  const bars = () => Array.from({ length: 30 }, (_, n) => h('i', { style: { '--n': n } }));
  const line = h('b');
  const tip = h('span');
  const chart = h('div', {
    class: 'chart', role: 'slider', tabindex: '0', 'aria-label': '每日新增 star',
    'aria-valuemin': 1, 'aria-valuemax': 30, 'aria-valuenow': 30,
  },
  h('div', { class: 'plot' }, h('div', { class: 'layer base' }, bars()), h('div', { class: 'layer win' }, bars())),
  h('div', { class: 'scrub', 'aria-hidden': 'true' }, line, tip));

  let at = 29;
  const show = (i) => {
    at = Math.min(29, Math.max(0, i));
    const d = dayAt(at);
    const width = chart.clientWidth;
    const x = ((at + .5) / 30) * width;
    tip.textContent = `${shortDay(d)}（${weekday(d)}）${chart.days[at] === null ? '沒有資料' : signed(chart.days[at])}`;
    line.style.transform = `translateX(${x}px)`;
    tip.style.transform = `translateX(${Math.min(width - tip.offsetWidth, Math.max(0, x - tip.offsetWidth / 2))}px)`;
    chart.classList.add('on');
    chart.setAttribute('aria-valuenow', at + 1);
    chart.setAttribute('aria-valuetext', `${shortDay(d)} ${weekday(d)}，${daySpoken(chart.days[at])}`);
  };
  const hide = () => chart.classList.remove('on');
  const follow = (e) => {
    const box = chart.getBoundingClientRect();
    show(Math.floor(((e.clientX - box.left) / box.width) * 30));
  };
  chart.addEventListener('pointermove', follow);
  chart.addEventListener('pointerdown', follow);
  chart.addEventListener('pointerleave', hide);
  chart.addEventListener('pointercancel', hide);
  chart.addEventListener('blur', hide);
  chart.addEventListener('keydown', (e) => {
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, ArrowDown: at - 1, ArrowUp: at + 1, Home: 0, End: 29 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    show(chart.classList.contains('on') ? to : e.key === 'Home' ? 0 : 29);
  });

  if (days) setDays(chart, days);
  return chart;
}

const axis = () => h('div', { class: 'axis', 'aria-hidden': 'true' }, h('span', {}, shortDay(dayAt(0))), h('span', {}, '每天新增的 star'), h('span', {}, shortDay(dayAt(29))));

function spark(days) {
  const max = Math.max(1, ...days);
  const d = days.map((n, i) => {
    if (n === null) return '';
    const y = Math.max(1, Math.round((n / max) * 38));
    return `M${i * 6 + 1} ${40 - y}h4v${y}h-4z`;
  }).join('');
  const svg = () => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    s.setAttribute('viewBox', '0 0 180 40');
    p.setAttribute('d', d);
    s.append(p);
    return s;
  };
  return h('div', { class: 'spark' }, svg(), h('div', { class: 'win' }, svg()));
}

/* ---------- 一列 ---------- */

function metaLine(repo, count) {
  return h('p', { class: 'meta' },
    repo.lang && h('span', { class: 'lang', style: { '--c': LANG_COLORS[repo.lang] || '' } }, repo.lang),
    repo.topics.slice(0, count).map((t) => h('span', {}, t)));
}

function buildRow(item) {
  const { repo, who, id } = item;
  const rank = h('span', { class: 'rank' });
  const main = h('b');
  const sub = h('small');
  const fig = h('div', { class: 'fig' }, main, sub);
  const share = (value, max) => h('div', { class: 'viz share', 'aria-hidden': 'true' }, h('i', { style: { width: `${(value / max) * 100}%` } }));
  let li;

  if (who) {
    const org = id.startsWith('orgs');
    li = h('li', { class: 'row' }, h('div', { class: 'line who' }, rank,
      h('div', { class: 'person' },
        h('img', { class: `avatar${org ? ' org' : ''}`, src: avatarUrl(who, 112), width: 56, height: 56, alt: '', loading: 'lazy' }),
        h('div', {},
          h('h2', { class: 'name' }, outLink(userUrl(who), {}, h('strong', {}, who.name), who.name === who.login ? null : ` ${who.login}`)),
          who.bio && h('p', { class: 'sum' }, who.bio))),
      share(who.followers, data.creators[org ? 'orgs' : 'people'][0].followers), fig));
  } else {
    const key = `d-${id.replace(/[^\w-]/g, '-')}`;
    const trend = id.startsWith('trend');
    const toggle = h('button', {
      class: 'toggle', type: 'button', 'aria-expanded': 'false', 'aria-controls': key,
      'aria-label': `${repo.owner}/${repo.name} 的詳細資料`, onclick: () => toggleRow(li, item),
    }, chevron());
    li = h('li', { class: 'row' },
      h('div', { class: 'line' }, rank,
        h('div', { class: 'body' },
          h('h2', { class: 'name' }, outLink(repoUrl(repo), {}, `${repo.owner}/`, h('strong', {}, repo.name))),
          h('p', { class: 'sum' }, repo.zh || repo.desc || '這個專案沒有提供說明。'),
          metaLine(repo, 3)),
        trend ? h('div', { class: 'viz', 'aria-hidden': 'true' }, spark(repo.days)) : share(repo.stars, data.repos[data.total[0]].stars),
        fig, toggle),
      h('div', { class: 'detail', id: key, hidden: true }));
  }
  li.parts = { rank, main, sub };
  return li;
}

function updateRow(li, item) {
  const { rank, main, sub } = li.parts;
  const { repo, who } = item;
  li.value = item.rank;
  rank.textContent = item.rank;
  if (who) {
    main.textContent = num(who.followers);
    const { days, n } = who.grew || {};
    sub.textContent = n ? `${days} 天${n > 0 ? '多' : '少'} ${num(Math.abs(n))} 人` : '人追蹤';
  } else if (state.board === 'total') {
    main.textContent = num(repo.stars);
    sub.textContent = `${num(repo.forks)} 個 fork`;
  } else {
    const m = measure(repo);
    if (state.board === 'gain') {
      main.textContent = `+${num(m.gain)}`;
      sub.textContent = `共 ${num(repo.stars)}`;
    } else {
      main.textContent = percent(m.rate);
      sub.textContent = `${num(m.from)} → ${num(m.to)}`;
    }
  }
}

const percent = (rate) => `+${rate < .1 ? (rate * 100).toFixed(1) : num(Math.round(rate * 100))}%`;

function fillDetail(box, repo) {
  const fact = (label, value) => value != null && h('div', {}, h('dt', {}, label), h('dd', {}, value));
  const url = repoUrl(repo);
  box.replaceChildren(...[
    repo.days && makeChart(repo.days),
    repo.days && axis(),
    repo.desc && h('p', { class: 'orig', lang: /[\u3400-\u9fff]/.test(repo.desc) ? null : 'en' }, repo.desc),
    h('dl', { class: 'facts' },
      fact('總 star', num(repo.stars)), fact('Fork', num(repo.forks)), fact('未關閉的 issue', num(repo.issues)),
      fact('授權', repo.license || '未標示'), fact('建立', repo.created), fact('最近推送', repo.pushed)),
    repo.topics.length && h('div', { class: 'tags' }, repo.topics.map((t) =>
      h('button', { type: 'button', 'aria-label': `只看主題 ${t}`, onclick: () => { change({ topic: t }); scrollTo({ top: 0 }); } }, t))),
    h('div', { class: 'acts' }, outLink(url, { class: 'btn' }, '在 GitHub 開啟'), copyButton(url)),
  ].filter(Boolean));
}

function copyButton(url) {
  const btn = h('button', { type: 'button', class: 'btn soft' }, '複製網址');
  let timer;
  btn.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(url); btn.textContent = '已複製'; } catch { btn.textContent = '複製失敗，請手動複製'; }
    clearTimeout(timer);
    timer = setTimeout(() => { btn.textContent = '複製網址'; }, 1600);
  });
  return btn;
}

function toggleRow(li, item) {
  const box = li.querySelector('.detail');
  const open = box.hidden;
  flip(() => {
    if (open && !box.childElementCount) fillDetail(box, item.repo);
    box.hidden = !open;
    li.querySelector('.toggle').setAttribute('aria-expanded', open);
  });
  opened[open ? 'add' : 'delete'](li);
  if (open && !reduced.matches) box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
}

/* ---------- 重新排名的動畫 ----------
   先記下每列現在的位置，改完內容後從舊位置滑到新位置，只動 transform。
   連續切換時會從動畫進行到一半的位置接著走，不會跳回原點。 */

const moving = new WeakMap();
const EASE = CSS.supports('transition-timing-function', 'linear(0, 1)')
  ? 'linear(0, .186, .466, .682, .821, .903, .949, .973, .986, .993, 1)' : 'cubic-bezier(.23, 1, .32, 1)';

function flip(mutate) {
  if (reduced.matches) return mutate();
  const list = $('rows');
  const top = (li) => li.getBoundingClientRect().top;
  const near = (y) => y > -400 && y < innerHeight + 200;
  const before = new Map([...list.children].map((li) => [li, top(li)]));
  mutate();
  for (const li of before.keys()) moving.get(li)?.cancel();
  // 先量完所有位置再開始動，避免反覆觸發排版
  const jobs = [];
  for (const li of list.children) {
    const now = top(li);
    const old = before.get(li);
    if (old === undefined) {
      if (near(now)) jobs.push([li, [{ opacity: 0 }, { opacity: 1 }], 220, 'ease-out']);
    } else if (Math.abs(old - now) > 1 && (near(old) || near(now))) {
      // 從畫面外很遠的地方進來時，只從畫面邊緣開始滑
      const shift = near(old) ? old - now : Math.sign(old - now) * Math.min(Math.abs(old - now), innerHeight);
      jobs.push([li, [{ transform: `translateY(${shift}px)` }, { transform: 'none' }], 450, EASE]);
    }
  }
  for (const [li, frames, duration, easing] of jobs) moving.set(li, li.animate(frames, { duration, easing }));
}

/* ---------- 第一名 ---------- */

let leadChart = null;
let leadKey = '';

function headline(item) {
  const { repo, who } = item;
  const { q, lang, topic } = state;
  const link = (href, text) => outLink(href, {}, text);
  let scope = '';
  if (filtering()) {
    const active = [q.trim(), who ? '' : lang, who ? '' : topic].filter(Boolean).length;
    scope = active > 1 ? '符合條件的專案中，' : q.trim() ? `符合「${q.trim()}」的${who ? '帳號' : '專案'}中，` : lang ? `${lang} 專案中，` : `${topic} 主題中，`;
  }
  if (who) {
    return [scope, state.kind === 'orgs' ? '最多人追蹤的組織是\u00a0' : '最多人追蹤的開發者是\u00a0', [link(userUrl(who), who.name), '，'], `有 ${num(who.followers)} 人`];
  }
  const name = [link(repoUrl(repo), repo.name), '，'];
  if (state.board === 'total') return [scope, '目前 star 最多的是\u00a0', name, `共 ${num(repo.stars)} 顆`];
  const m = measure(repo);
  if (state.board === 'gain') return [scope, `${periodWord()}新增最多的是\u00a0`, name, `多了 ${num(m.gain)} 顆 star`];
  return [scope, `${periodWord()}爬最快的是\u00a0`, name, `從 ${num(m.from)} 顆到 ${num(m.to)} 顆`];
}

function renderLead(item, animate) {
  const lead = $('lead');
  lead.hidden = !item;
  if (!item) { leadKey = ''; return; }
  const { repo, who } = item;

  $('headline').replaceChildren(...headline(item).filter((x) => x.length).map((part) => h('span', {}, part)));

  const avatar = $('lead-avatar');
  avatar.hidden = !who;
  if (who) {
    avatar.src = avatarUrl(who, 176);
    avatar.classList.toggle('org', state.kind === 'orgs');
  }
  const text = who ? who.bio : repo.zh || repo.desc;
  $('lead-sum').textContent = text;
  $('lead-sum').hidden = !text;
  $('lead-act').replaceChildren(outLink(who ? userUrl(who) : repoUrl(repo), { class: 'btn' }, '在 GitHub 開啟'),
    who ? h('p', { class: 'meta' }, h('span', {}, `${num(who.repos)} 個公開專案`), who.location && h('span', {}, who.location)) : metaLine(repo, 4));

  const slot = $('lead-chart');
  const days = repo?.days;
  slot.hidden = !days;
  if (days) {
    if (leadChart) setDays(leadChart, days);
    else {
      // 進場只做一次：長條從左到右長出來。
      leadChart = makeChart(days.map(() => 0));
      leadChart.classList.add('intro');
      slot.append(leadChart, axis());
      void leadChart.offsetWidth;
      setDays(leadChart, days);
      setTimeout(() => leadChart.classList.remove('intro'), 800);
    }
  }

  const key = state.board + state.period + item.id;
  if (animate && key !== leadKey && !reduced.matches) {
    lead.firstElementChild.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
  }
  leadKey = key;
}

/* ---------- 控制列 ---------- */

function fillPicker(select, all, key, items) {
  const counts = new Map();
  for (const { repo } of items) for (const v of [repo[key]].flat()) if (v) counts.set(v, (counts.get(v) || 0) + 1);
  const value = key === 'lang' ? state.lang : state.topic;
  const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 40);
  if (value && !top.some(([v]) => v === value)) top.push([value, counts.get(value) || 0]);
  select.replaceChildren(new Option(all, ''), ...top.map(([v, n]) => new Option(`${v}（${n}）`, v)));
  select.value = value;
  select.parentElement.classList.toggle('on', Boolean(value));
}

function syncControls(items) {
  const { board, period, kind } = state;
  root.dataset.board = board;
  root.dataset.period = period;
  document.title = `${TITLES[board]}｜GitHub 熱榜`;

  document.querySelector('.boards').style.setProperty('--i', BOARDS.indexOf(board));
  for (const a of document.querySelectorAll('.boards a')) {
    if (a.dataset.board === board) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }

  const creators = board === 'creators';
  $('period').hidden = creators || board === 'total';
  $('kind').hidden = !creators;
  $('lang-pick').hidden = $('topic-pick').hidden = creators;
  for (const [id, value] of [['period', period], ['kind', kind]]) {
    [...$(id).querySelectorAll('input')].forEach((input, i) => {
      input.checked = input.value === value;
      if (input.checked) $(id).style.setProperty('--i', i);
    });
  }
  if (!creators) {
    fillPicker($('lang'), '所有語言', 'lang', items);
    fillPicker($('topic'), '所有主題', 'topics', items);
  }
  const q = $('q');
  q.placeholder = creators ? '搜尋名稱或簡介…' : '搜尋名稱、摘要或主題…';
  if (q.value !== state.q) q.value = state.q;
}

function noteText(shown, all) {
  const unit = state.board === 'creators' ? '個帳號' : '個專案';
  if (filtering()) return `${num(all)} ${unit}中有 ${num(shown)} 個符合`;
  if (state.board === 'total' || state.board === 'creators') return '';
  const { period } = state;
  if (data.sample) return `範例資料：只從 ${data.tracked} 個專案計算，不是完整排名。`;
  if (data.covered[period] < data.tracked * .95) {
    const full = longDay(taipeiDate(Date.parse(data.since) + PERIODS[period] * 86400000));
    return `剛上線，這份榜單先從成長最快的 ${num(data.covered[period])} 個專案計算，${full}起涵蓋全部 ${num(data.tracked)} 個。`;
  }
  if (period === '1d' && data.estimated) return '前一天沒有更新成功，昨日的數字是用前後兩次資料推算的。';
  return '';
}

/* ---------- 主畫面 ---------- */

function render({ move = false, fade = false } = {}) {
  const all = ranked();
  syncControls(all);
  const items = all.filter(matches);

  const draw = () => {
    renderLead(items[0], move);
    $('rows').replaceChildren(...items.slice(1).map((item) => {
      let li = rowCache.get(item.id);
      if (!li) rowCache.set(item.id, li = buildRow(item));
      updateRow(li, item);
      return li;
    }));
  };
  if (move) flip(draw); else draw();

  $('note').textContent = noteText(items.length, all.length);
  $('clear').hidden = !filtering();
  $('live').textContent = `${TITLES[state.board]}，共 ${items.length} 筆`;
  showBlank(items.length ? null : {
    title: '沒有符合的結果',
    text: '換個關鍵字，或清除篩選看完整榜單。',
    action: '清除篩選', run: clearFilters,
  });
  if (fade && !reduced.matches) {
    for (const id of ['lead', 'rows']) $(id).animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
  }
}

function showBlank(info) {
  $('blank').hidden = !info;
  if (!info) return;
  $('blank-title').textContent = info.title;
  $('blank-text').textContent = info.text;
  $('blank-act').hidden = !info.action;
  $('blank-act').textContent = info.action || '';
  $('blank-act').onclick = info.run || null;
}

function closeAll() {
  for (const li of opened) {
    li.querySelector('.detail').hidden = true;
    li.querySelector('.toggle').setAttribute('aria-expanded', 'false');
  }
  opened.clear();
}

// 打字搜尋不做動畫；按鈕切換才做。
function change(patch, { typing = false } = {}) {
  const swap = (patch.board && patch.board !== state.board) || (patch.kind && patch.kind !== state.kind);
  const push = swap || (patch.period && patch.period !== state.period);
  state = { ...state, ...patch };
  if (swap) closeAll();
  writeUrl(push);
  render({ move: !typing && !swap, fade: swap });
  if (swap) scrollTo({ top: 0 });
}

function clearFilters() {
  change({ q: '', lang: '', topic: '' });
  $('q').focus({ preventScroll: true });
}

/* ---------- 事件 ---------- */

document.querySelector('.boards').addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a || !data || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
  e.preventDefault();
  // 再點一次目前的榜單就回到頂端
  if (a.dataset.board === state.board) scrollTo({ top: 0, behavior: reduced.matches ? 'auto' : 'smooth' });
  else change({ board: a.dataset.board });
});

for (const id of ['period', 'kind']) {
  const seg = $(id);
  seg.addEventListener('change', (e) => data && change({ [id]: e.target.value }));
  // 按住可以直接滑到另一格，底色跟著手指走
  let held = null;
  seg.addEventListener('pointerdown', (e) => { held = e.pointerId; });
  addEventListener('pointerup', () => { held = null; });
  addEventListener('pointercancel', () => { held = null; });
  seg.addEventListener('pointermove', (e) => {
    if (held !== e.pointerId || !data) return;
    const inputs = [...seg.querySelectorAll('input')];
    const box = seg.getBoundingClientRect();
    const i = Math.min(inputs.length - 1, Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * inputs.length)));
    if (inputs[i].value !== state[id]) change({ [id]: inputs[i].value });
  });
}

$('q').addEventListener('input', (e) => data && change({ q: e.target.value }, { typing: true }));
$('q').addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (state.q) { e.preventDefault(); change({ q: '' }, { typing: true }); } else e.target.blur();
});
$('lang').addEventListener('change', (e) => change({ lang: e.target.value }));
$('topic').addEventListener('change', (e) => change({ topic: e.target.value }));
$('clear').addEventListener('click', clearFilters);

addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input:not([type=radio]), textarea, select')) return;
  e.preventDefault();
  $('q').focus();
  $('q').select();
});

addEventListener('popstate', () => {
  if (!data) return;
  state = readUrl();
  closeAll();
  render({ fade: true });
});

/* ---------- 啟動 ---------- */

function showFreshness() {
  const at = new Date(data.updatedAt);
  const time = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(at);
  const stale = Date.now() - at > 36 * 3600000;
  $('fresh').textContent = stale ? `資料停在 ${time}` : `${time} 更新`;
  $('fresh').classList.toggle('stale', stale);
}

async function start() {
  showBlank({ title: '載入榜單中…', text: '' });
  try {
    const res = await fetch('data/boards.json');
    if (!res.ok) throw new Error(res.status);
    data = await res.json();
  } catch (e) {
    console.error(e);
    showBlank({ title: '讀不到榜單資料', text: '請確認網路連線後再試一次。', action: '重新載入', run: start });
    return;
  }
  $('board').removeAttribute('aria-busy');
  showFreshness();
  render();
}
start();
