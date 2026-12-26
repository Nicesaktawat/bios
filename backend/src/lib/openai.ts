import { z } from 'zod';

export function openAIConfigured() {
  return Boolean(process.env.OPENAI_API_KEY || process.env.BIOS_LLM_KEY);
}

export async function openAIReply(instruction: string, context: object, options: {
  maxTokens: number;
  actions?: readonly string[];
  json?: boolean;
}): Promise<string> {
  const key = process.env.OPENAI_API_KEY || process.env.BIOS_LLM_KEY;
  if (!key) throw new Error('OpenAI is not configured.');
  const response = await fetch(process.env.BIOS_LLM_URL || 'https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || process.env.BIOS_LLM_MODEL || 'gpt-4o-mini',
      max_completion_tokens: options.maxTokens,
      store: false,
      messages: [
        { role: 'system', content: instruction },
        { role: 'user', content: JSON.stringify(context) },
      ],
      ...(options.actions ? { response_format: {
        type: 'json_schema', json_schema: { name: 'bios_action', strict: true, schema: {
          type: 'object', properties: { action: { type: 'string', enum: options.actions } }, required: ['action'], additionalProperties: false,
        } },
      } } : options.json ? { response_format: { type: 'json_object' } } : {}),
    }),
  });
  if (!response.ok) {
    if (response.status === 429) throw new Error('OpenAI rate limit or quota reached.');
    if (response.status === 401 || response.status === 403) throw new Error('OpenAI rejected the configured credentials.');
    throw new Error('OpenAI is unavailable.');
  }
  const body = await response.json();
  const message = body.choices?.[0]?.message;
  const text = message?.content?.trim() || message?.refusal?.trim();
  if (typeof text !== 'string' || !text) throw new Error('OpenAI returned an empty reply.');
  return text;
}

export async function openAIJson<T>(instruction: string, context: object, schema: z.ZodType<T>, maxTokens = 200): Promise<T> {
  const text = await openAIReply(instruction, context, { maxTokens, json: true });
  try { return schema.parse(JSON.parse(text)); }
  catch { throw new Error('OpenAI did not return a usable reply.'); }
}

export async function chooseAction<T extends string>(allowed: readonly T[], instruction: string, context: object): Promise<T> {
  const text = await openAIReply(instruction, context, { maxTokens: 150, actions: allowed });
  try {
    const parsed = z.object({ action: z.enum(allowed as [T, ...T[]]) }).strict().parse(JSON.parse(text));
    return parsed.action;
  } catch { throw new Error('OpenAI did not return an allowed action.'); }
}
