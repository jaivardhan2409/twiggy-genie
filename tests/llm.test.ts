import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { config } from '../server/config.ts';
import { ChatCompletions } from '../server/agent/llm.ts';

let replies: { status?: number; headers?: Record<string, string>; chunks?: unknown[] }[] = [];
const seen: any[] = [];
const fake = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; }).on('end', () => {
    seen.push({ auth: req.headers.authorization, body: JSON.parse(body) });
    const r = replies.shift()!;
    res.writeHead(r.status ?? 200, r.headers);
    const wire = Buffer.from((r.chunks ?? []).map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n');
    for (let i = 0; i < wire.length; i += 7) res.write(wire.subarray(i, i + 7)); // split mid-line and mid-character
    res.end();
  });
});
before(async () => {
  await new Promise<void>((r) => fake.listen(0, r));
  Object.assign(config.llm, { baseUrl: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`, apiKey: 'test-key', model: 'fake' });
});
after(() => { fake.close(); });

const ask = async () => {
  let text = '';
  const out = await new ChatCompletions().complete({ messages: [{ role: 'user', content: 'hi' }], tools: [], context: null, onText: (d) => { text += d; } });
  return { ...out, streamed: text };
};
const delta = (d: object) => ({ choices: [{ delta: d }] });

test('streams text and reads token usage', async () => {
  replies = [{ chunks: [delta({ content: 'Dosa for ₹' }), delta({ content: '249' }), { choices: [], usage: { prompt_tokens: 10, completion_tokens: 4 } }] }];
  const r = await ask();
  assert.deepEqual([r.text, r.streamed, r.tokensIn, r.tokensOut], ['Dosa for ₹249', 'Dosa for ₹249', 10, 4]);
  assert.equal(seen.at(-1).auth, 'Bearer test-key');
});

test('joins tool arguments that arrive in pieces, for parallel calls', async () => {
  replies = [{ chunks: [
    delta({ tool_calls: [{ index: 0, id: 'a', function: { name: 'add_to_cart', arguments: '{"dish_' } }, { index: 1, id: 'b', function: { name: 'view_cart', arguments: '' } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: 'id":"D0001"}' } }] }),
  ] }];
  const { toolCalls } = await ask();
  assert.deepEqual(toolCalls.map((c) => [c.id, c.function.name, c.function.arguments]), [['a', 'add_to_cart', '{"dish_id":"D0001"}'], ['b', 'view_cart', '']]);
});

test('handles whole calls without an index and keeps provider extras such as thought signatures', async () => {
  const extra_content = { google: { thought_signature: 'sig' } };
  replies = [{ chunks: [
    delta({ tool_calls: [{ id: 'a', type: 'function', extra_content, function: { name: 'x', arguments: '{}' } }] }),
    delta({ tool_calls: [{ id: 'b', type: 'function', function: { name: 'y', arguments: '{}' } }] }),
  ] }];
  const { toolCalls } = await ask();
  assert.equal(toolCalls.length, 2);
  assert.deepEqual(toolCalls[0].extra_content, extra_content);
});

test('retries when rate limited, and fails fast on a bad key', async () => {
  replies = [{ status: 429, headers: { 'retry-after': '0.05' } }, { chunks: [delta({ content: 'ok' })] }];
  assert.equal((await ask()).text, 'ok');
  config.llm.maxRetries = 2;
  replies = [{ status: 503, headers: { 'retry-after': '0.01' } }, { status: 503, headers: { 'retry-after': '0.01' } }, { status: 503 }];
  await assert.rejects(ask(), /503/, 'gives up after the last retry');
  replies = [{ status: 401 }];
  await assert.rejects(ask(), /401/);
});

test('constrained selection requires a bounded tool call and disables sampling', async () => {
  replies = [{ chunks: [delta({ tool_calls: [{ index: 0, id: 's', function: { name: 'add_to_cart', arguments: '{"dish_id":"D0001"}' } }] })] }];
  const r = await new ChatCompletions().complete({
    messages: [{ role: 'user', content: 'dosa' }], tools: [], context: null, onText: () => {}, requiredTool: true,
  });
  const body = seen.at(-1).body;
  assert.equal(body.tool_choice, 'required');
  assert.equal(body.max_tokens, 80);
  assert.equal(body.temperature, 0);
  assert.equal(r.toolCalls[0].function.name, 'add_to_cart');
});
