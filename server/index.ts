import { createApp } from './app.ts';
import { config } from './config.ts';

const { listen, genie } = await createApp();
const server = await listen(config.port);
console.log(`Twiggy is running on http://localhost:${config.port}`);
console.log(`MCP endpoint: http://localhost:${config.port}/mcp`);
console.log(`Genie model: ${genie.model}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { server.close().finally(() => process.exit(0)); });
}
