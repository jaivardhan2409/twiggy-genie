import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { config } from '../server/config.ts';
import { createApp } from '../server/app.ts';

export async function start() {
  config.rateLimits = false;
  config.llm.baseUrl = ''; // tests never call a paid model
  // In-memory Postgres by default. Set TEST_DATABASE_URL to run the same tests on a real, disposable database.
  config.databaseUrl = process.env.TEST_DATABASE_URL ?? '';
  const built = await createApp({ memory: !config.databaseUrl });
  const server = await built.listen(0);

  const evalToken = async (profile: object) => {
    const res = await fetch(`${server.url}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(profile) });
    return { status: res.status, body: await res.json() as any };
  };
  const clients: Client[] = [];
  /** A real MCP client over Streamable HTTP, for a fresh user with this profile. */
  const connect = async (profile: object = {}) => {
    const { body } = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', ...profile });
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${body.token}` } } }));
    clients.push(client);
    const call = async (name: string, args: object = {}) => {
      const r: any = await client.callTool({ name, arguments: args as any });
      const text = r.content[0].text;
      let data: any;
      try { data = JSON.parse(text); } catch { data = { error: { code: 'PROTOCOL', message: text } }; }
      return { ok: !r.isError, data, code: data.error?.code as string | undefined };
    };
    return { client, call, token: body.token as string };
  };
  return { ...built, url: server.url, evalToken, connect, close: async () => { await Promise.all(clients.map((c) => c.close())); await server.close(); } };
}

/** Sends one chat message and collects the event stream. */
export async function chat(url: string, token: string, message: string, conversation_id?: string) {
  const res = await fetch(`${url}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ message, conversation_id }),
  });
  const events = (await res.text()).split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
  return {
    events, text: events.filter((e) => e.type === 'text').map((e) => e.delta).join(''),
    conversation: events.find((e) => e.type === 'conversation')?.id as string,
    tools: events.filter((e) => e.type === 'tool_start').map((e) => e.name as string),
    preview: events.findLast((e) => e.type === 'preview')?.preview, order: events.findLast((e) => e.type === 'order')?.order,
    metrics: events.find((e) => e.type === 'done')?.metrics, error: events.find((e) => e.type === 'error')?.message,
  };
}
