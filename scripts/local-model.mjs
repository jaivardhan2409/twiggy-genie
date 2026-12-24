// Launch the tested local, tool-calling model without a cloud account or a key in .env.
import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { homedir, availableParallelism } from 'node:os';
import { join, dirname } from 'node:path';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { createServer } from 'node:net';

const name = 'Qwen3-0.6B-Q4_0';
const revision = 'afe8ad3577aa22500b3cd1c880f153b3b0e1cae8';
const expected = 'da2572f16c06133561ce56accaa822216f2391ef4d37fba427801cd6736417d4';
const model = process.env.TWIGGY_MODEL_FILE || join(homedir(), '.cache', 'twiggy', name + '.gguf');
const binary = process.env.LLAMA_SERVER || 'llama-server';
const evaluating = process.argv[2] === 'eval';

async function verify(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest('hex') !== expected) throw new Error('Model checksum mismatch. Check the model path and file before restarting.');
}

async function prepare() {
  if (existsSync(model)) return verify(model);
  if (process.env.TWIGGY_MODEL_FILE) throw new Error('TWIGGY_MODEL_FILE does not exist.');
  console.log('Downloading Qwen3 0.6B Q4_0 (429 MB) from Hugging Face to your local cache…');
  await mkdir(dirname(model), { recursive: true });
  const tmp = model + '.' + process.pid + '.part';
  try {
    const r = await fetch('https://huggingface.co/ggml-org/Qwen3-0.6B-GGUF/resolve/' + revision + '/' + name + '.gguf');
    if (!r.ok || !r.body) throw new Error('Model download failed. HTTP ' + r.status);
    await pipeline(r.body, createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
    await verify(tmp);
    await rename(tmp, model);
  } finally {
    await rm(tmp, { force: true });
  }
}

async function run() {
  const check = spawnSync(binary, ['--version'], { stdio: 'ignore' });
  if (check.status !== 0) throw new Error('Install llama.cpp with llama-server on PATH, or set LLAMA_SERVER to its executable.');
  await prepare();
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = String(probe.address().port);
  await new Promise(resolve => probe.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  const key = randomBytes(32).toString('hex');
  const runtime = spawn(binary, ['--host', '127.0.0.1', '--port', port, '-m', model, '--alias', name,
    '--reasoning', 'off', '--jinja', '--no-warmup', '-np', '1', '-c', '16384', '-t', String(Math.min(3, availableParallelism()))],
    { env: { ...process.env, LLAMA_API_KEY: key }, stdio: ['ignore', 'ignore', 'inherit'] });
  let app;
  let stopping = false;
  const stop = () => { stopping = true; app?.kill(); runtime.kill(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  runtime.once('exit', () => { if (!stopping) app?.kill(); });
  try {
    let ready = false;
    for (let i = 0; i < 180 && !stopping; ++i) {
      if (runtime.exitCode !== null || runtime.signalCode) throw new Error('The local inference server stopped during startup.');
      const r = await fetch(base + '/v1/models', { headers: { authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(2000) }).catch(() => null);
      if (r?.ok && (await r.json()).data?.some(m => m.id === name)) { ready = true; break; }
      await sleep(1000);
    }
    if (stopping) return;
    if (!ready) throw new Error('The local model did not become ready.');
    const target = evaluating ? ['evals/run.ts', '--concurrency', '1', ...process.argv.slice(3)] : ['server/index.ts'];
    app = spawn(process.execPath, target, { stdio: 'inherit', env: { ...process.env, LLM_BASE_URL: base + '/v1', LLM_MODEL: name,
      LLM_MODE: 'select', LLM_API_KEY: key, LLM_PRICE_IN: '0', LLM_PRICE_OUT: '0', HOST: '127.0.0.1' } });
    const [code] = await once(app, 'exit');
    process.exitCode = code ?? 1;
  } finally { stop(); }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
