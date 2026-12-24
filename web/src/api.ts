export interface Profile { name: string; city: string; area?: string; address: string; diet: string; allergens: string[]; budget: number | null }
export interface User extends Profile { allergy_hold?: boolean; active_limit?: number | null; id: string; email: string }
export interface Meta { demo: boolean; cities: Record<string, string[]>; diets: string[]; allergens: string[]; model: string; llm: boolean }
export interface CartItem { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; veg_type: 'veg' | 'egg' | 'nonveg' }
export interface Cart { restaurant: { id: string; name: string; cuisine: string } | null; items: CartItem[]; item_count: number; total: number; eta_minutes: number | null; budget: number | null; over_budget: boolean }
export interface Preview extends Cart { delivery_address: string; needs_second_confirmation: boolean }
export interface Order { order_id: string; status: string; restaurant: { id: string; name: string }; items: { name: string; quantity: number }[]; total: number; eta_minutes: number; can_cancel: boolean }
export type ChatEvent =
  | { type: 'conversation'; id: string } | { type: 'text'; delta: string }
  | { type: 'tool_start'; id: string; name: string; args: Record<string, unknown> }
  | { type: 'tool_end'; id: string; ok: boolean; ms: number; summary: string }
  | { type: 'preview'; preview: Preview } | { type: 'order'; order: Order }
  | { type: 'done'; awaiting_yes: boolean } | { type: 'error'; message: string };

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, ...(body !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  } catch { throw new Error('You seem to be offline. Check your connection and try again.'); }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message ?? 'Something went wrong. Try again.');
  return data as T;
}

export async function streamChat(message: string, conversation_id: string | undefined, onEvent: (e: ChatEvent) => void) {
  const res = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, conversation_id }) });
  if (!res.ok || !res.body) throw new Error((await res.json().catch(() => null))?.error?.message ?? 'Genie is not answering. Try again.');
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += value;
    const parts = buffer.split('\n\n');
    buffer = parts.pop()!;
    for (const p of parts) if (p.startsWith('data: ')) onEvent(JSON.parse(p.slice(6)));
  }
}

const format = new Intl.NumberFormat('en-IN');
export const rupees = (n: number) => `₹${format.format(n)}`;
export const DIET_LABEL: Record<string, string> = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-vegetarian' };
export const words = (s: string) => s.replaceAll('_', ' ');
