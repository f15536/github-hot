// 模擬的 Gemini 和 README 來源。
// 請求的格式照官方文件檢查，次數限制用免費版的規則，錯誤格式照實際收到的回應。

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Google 在金鑰、額度這一關擋下時的格式：外面多包一層陣列，code 是數字
export const gateway = (status, name, message, details = []) => json(status, [{ error: { code: status, message, status: name, details } }]);
// 官方文件上的格式
export const documented = (status, code, message = '') => json(status, { error: { code, message } });

export const perDayError = () => gateway(429, 'RESOURCE_EXHAUSTED', 'You exceeded your current quota.', [
  { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaValue: '500' }] },
  { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '9663s' },
]);
export const badKeyError = () => gateway(400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.', [
  { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' },
]);

export const answer = (text, { status = 'completed', ...rest } = {}) => json(200, {
  id: 'v1_test', object: 'interaction', status, model: 'gemini-3.5-flash-lite',
  steps: [{ type: 'thought', signature: 'x' }, { type: 'model_output', content: [{ type: 'text', text }] }],
  usage: { total_input_tokens: 1, total_output_tokens: 1, total_tokens: 2 }, ...rest,
});
export const summary = (text) => answer(JSON.stringify({ summary: text }));

// 每個專案的摘要都不一樣，才看得出有沒有張冠李戴
export const expected = (name) => `代號 ${name.replace('/', ' ')} 的測試專案，說明它能做什麼。`;

export function createFakeGemini({ clock = { t: Date.parse('2027-01-02T00:00:00Z') }, perMinute = 15, perDay = 500 } = {}) {
  const sent = [];
  // 好幾個請求同時在等的時候，時間要一起過，不能各自累加。所以照醒來的先後，一個一個叫醒。
  const sleepers = [];
  const wakeNext = () => {
    sleepers.sort((a, b) => a.at - b.at);
    const { at, wake } = sleepers.shift();
    clock.t = Math.max(clock.t, at);
    wake();
    if (sleepers.length) setTimeout(wakeNext);
  };
  const fake = {
    clock,
    now: () => clock.t,
    sleep: (ms) => new Promise((wake) => { if (sleepers.push({ at: clock.t + ms, wake }) === 1) setTimeout(wakeNext); }),
    asked: [], // 每次請求的內容
    rejected: 0,
    // 測試可以換掉這兩個。回傳 Response 或摘要文字，null 代表用預設的回答
    reply: () => null,
    readme: (name) => `# ${name}\n${'這是一段介紹專案用途的文字。'.repeat(20)}`,
  };

  function interactions(init) {
    const body = JSON.parse(init.body);
    const problem =
      init.method !== 'POST' ? 'method'
      : init.headers['Api-Revision'] !== '2026-05-20' ? 'Api-Revision'
      : Object.keys(body).find((k) => !['model', 'system_instruction', 'input', 'store', 'generation_config', 'response_format'].includes(k))
      || Object.keys(body.generation_config).find((k) => !['thinking_level', 'max_output_tokens'].includes(k))
      || (!['minimal', 'low', 'medium', 'high'].includes(body.generation_config.thinking_level) && 'thinking_level')
      || ((body.response_format.type !== 'text' || body.response_format.mime_type !== 'application/json' || !body.response_format.schema) && 'response_format');
    if (problem) return documented(400, 'parameter_unknown', problem);
    if (init.headers['x-goog-api-key'] !== 'test-key') return badKeyError();

    clock.t += 1000;
    if (sent.length >= perDay) { fake.rejected++; return perDayError(); }
    if (sent.filter((t) => t > clock.t - 60_000).length >= perMinute) { fake.rejected++; return documented(429, 'rate_limit_exceeded', 'Too many requests per minute'); }
    sent.push(clock.t);

    const name = body.input.match(/^名稱：(\S+)/)[1];
    fake.asked.push({ name, ...body });
    const reply = fake.reply(name, body, fake.asked.length) ?? expected(name);
    return typeof reply === 'string' ? summary(reply) : reply;
  }

  fake.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url === ENDPOINT) return interactions(init);
    const name = url.match(/^https:\/\/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\/HEAD\/README\.md$/)?.[1];
    if (name) return new Response(fake.readme(name));
    return new Response('Not Found', { status: 404 });
  };
  return fake;
}
