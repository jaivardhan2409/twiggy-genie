import { config } from '../config.ts';

export interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string }; [extra: string]: unknown }
export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };
export interface ToolSpec { type: 'function'; function: { name: string; description: string; parameters: unknown } }
export interface Completion { modelCall?: boolean; text: string; toolCalls: ToolCall[]; tokensIn: number; tokensOut: number }
export interface CompletionRequest<Ctx = unknown> {
  messages: Message[]; tools: ToolSpec[]; context: Ctx; requiredTool?: boolean; onText: (delta: string) => void; signal?: AbortSignal;
}
export interface Llm<Ctx = unknown> { name: string; complete(req: CompletionRequest<Ctx>): Promise<Completion> }

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
});

/** Streaming client for any OpenAI-compatible chat completions API (Gemini, Groq, OpenRouter, Ollama and others). */
export class ChatCompletions implements Llm {
  name = config.llm.model;

  private async open(body: string, signal?: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
        method: 'POST', body, signal,
        headers: { 'content-type': 'application/json', ...(config.llm.apiKey && { authorization: `Bearer ${config.llm.apiKey}` }) },
      });
      if (res.ok && res.body) return res.body;
      const detail = (await res.text()).slice(0, 400);
      if (attempt >= config.llm.maxRetries || (res.status !== 429 && res.status < 500)) throw new Error(`LLM request failed with ${res.status}: ${detail}`);
      const wait = Number(res.headers.get('retry-after')) * 1000 || 1500 * 2 ** attempt;
      const ms = Math.min(wait, 30_000);
      console.warn(`${config.llm.model} is ${res.status === 429 ? 'rate limited' : 'busy'} (${res.status}). Retry ${attempt + 1} of ${config.llm.maxRetries} in ${Math.ceil(ms / 1000)} s.`);
      await sleep(ms, signal);
    }
  }

  async complete({ messages, tools, onText, signal, requiredTool }: CompletionRequest): Promise<Completion> {
    const deadline = AbortSignal.timeout(config.llm.timeoutMs);
    const stream = await this.open(JSON.stringify({
      model: config.llm.model, messages, tools, temperature: requiredTool ? 0 : 0.2, stream: true, stream_options: { include_usage: true },
      ...(requiredTool && { tool_choice: 'required', max_tokens: config.llm.model.startsWith('openai/gpt-oss-') ? 1024 : 80 }),
    }), signal ? AbortSignal.any([signal, deadline]) : deadline);
    const out: Completion = { text: '', toolCalls: [], tokensIn: 0, tokensOut: 0 };
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        const data = line.startsWith('data:') ? line.slice(5).trim() : '';
        if (!data || data === '[DONE]') continue;
        const event = JSON.parse(data);
        if (event.error) throw new Error(`LLM stream error: ${JSON.stringify(event.error).slice(0, 400)}`);
        if (event.usage) { out.tokensIn = event.usage.prompt_tokens ?? 0; out.tokensOut = event.usage.completion_tokens ?? 0; }
        const delta = event.choices?.[0]?.delta;
        if (delta?.content) { out.text += delta.content; onText(delta.content); }
        for (const part of delta?.tool_calls ?? []) {
          const { index, function: fn, ...extra } = part;
          // Some providers omit index and send each call whole. Others stream the arguments in pieces.
          const at = index ?? (extra.id ? out.toolCalls.length : out.toolCalls.length - 1);
          const call = (out.toolCalls[at] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
          // Keep unknown fields such as Gemini's thought signature: it must be sent back unchanged.
          for (const [k, v] of Object.entries(extra)) if (v) call[k] = v;
          if (fn?.name) call.function.name = fn.name;
          if (fn?.arguments) call.function.arguments += fn.arguments;
        }
      }
    }
    out.toolCalls = out.toolCalls.filter((c) => c?.function.name);
    for (const c of out.toolCalls) c.id ||= `call_${Math.random().toString(36).slice(2, 10)}`;
    return out;
  }
}
