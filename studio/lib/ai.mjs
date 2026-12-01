// Writes a promo-video script (scenes + on-screen text + voice-over) from a short business description.
// Providers: Claude (Anthropic SDK, structured output), DeepSeek and NVIDIA NIM (OpenAI-compatible chat APIs),
// and an offline template when no key is configured or a call fails. Keys come from the settings page.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import * as settings from './settings.mjs';

const Item = z.object({ icon: z.string().describe('one emoji'), text: z.string() });
const Scene = z.object({
  type: z.enum(['intro', 'features', 'offer', 'steps', 'cta']),
  title: z.string(),
  subtitle: z.string(),
  items: z.array(Item).describe('2-6 items for features/steps, 0-3 short badges for intro, empty otherwise'),
  price: z.string().describe('only for offer scenes, e.g. "$99" or "25,000 د.ع"; empty otherwise'),
  badge: z.string().describe('short label like "خصم 50%" for offer scenes; empty otherwise'),
  button: z.string().describe('call-to-action button text for cta scenes; empty otherwise'),
  link: z.string().describe('website / handle shown in the cta scene if the description gives one; empty otherwise'),
  voiceover: z.string().describe('what the narrator says during this scene; short'),
});
const Script = z.object({
  brand: z.object({ name: z.string(), tagline: z.string() }),
  style: z.enum(['glass', 'keynote', 'neon', 'ink']).describe('visual style that best fits the business'),
  colors: z.object({ primary: z.string(), secondary: z.string() }).describe('two hex brand colors that fit the business'),
  scenes: z.array(Scene),
});

const RULES = (lang, seconds) => `You write scripts for short promo videos (motion graphics) for small businesses.
Write in ${lang}, in a natural, punchy marketing voice (Iraqi / Gulf friendly when Arabic).
Structure: the first scene is "intro" (brand name + tagline), then 2-4 scenes chosen from "features", "offer" (one product/package with a price) and "steps" (how it works), and the last scene is "cta".
Keep on-screen text short: titles up to 5 words, subtitles up to 10 words, item texts up to 4 words.
Only use facts, prices, links and claims that appear in the description; never invent prices, phone numbers, guarantees or statistics. If the description has no price, do not make an offer scene with a price.
Keep the whole voice-over speakable in about ${seconds} seconds (about 2.3 Arabic words per second).`;
const JSON_SHAPE = `Return ONLY one JSON object, no markdown, with exactly this shape:
{"brand":{"name":"","tagline":""},"style":"glass|keynote|neon|ink","colors":{"primary":"#RRGGBB","secondary":"#RRGGBB"},
 "scenes":[{"type":"intro|features|offer|steps|cta","title":"","subtitle":"","items":[{"icon":"one emoji","text":""}],"price":"","badge":"","button":"","link":"","voiceover":""}]}`;

const KEYS = { claude: 'anthropicKey', deepseek: 'deepseekKey', nvidia: 'nvidiaKey' };
export function pickProvider(requested) {
  const want = requested || settings.get('provider') || 'auto';
  if (want === 'template') return 'template';
  if (KEYS[want]) return settings.get(KEYS[want]) ? want : 'template';
  return ['claude', 'deepseek', 'nvidia'].find((p) => settings.get(KEYS[p])) || 'template';
}

export async function writeScript({ description, seconds = 20, language = 'ar', provider: requested }) {
  const provider = pickProvider(requested);
  const lang = language === 'en' ? 'English' : 'Arabic';
  const user = `Language: ${lang}\nVideo length: ${seconds} seconds\n\nBusiness description:\n${description}`;
  if (provider === 'template') {
    return { source: 'template', note: 'لم يتم إعداد مفتاح للذكاء الاصطناعي، استخدمنا قالباً جاهزاً (أضف المفتاح من صفحة الإعدادات)', script: template(description) };
  }
  try {
    const script = provider === 'claude'
      ? await viaClaude(RULES(lang, seconds), user)
      : await viaOpenAICompatible(provider, `${RULES(lang, seconds)}\n${JSON_SHAPE}`, user);
    return { source: 'ai', provider, script: normalize(script) };
  } catch (error) {
    console.error(`[ai:${provider}]`, error instanceof Anthropic.APIError ? `${error.status} ${error.message}` : error.message);
    return { source: 'template', note: 'تعذّر الاتصال بالذكاء الاصطناعي، استخدمنا قالباً جاهزاً', script: template(description) };
  }
}

async function viaClaude(system, user) {
  const client = new Anthropic({ apiKey: settings.get('anthropicKey') });
  const response = await client.beta.messages.parse({
    model: settings.get('claudeModel') || 'claude-opus-5-5',
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default', // re-run on a fallback model if the request is declined
    output_config: { effort: 'medium', format: betaZodOutputFormat(Script) },
    system,
    messages: [{ role: 'user', content: user }],
  });
  if (response.stop_reason === 'refusal') throw new Error('request declined');
  if (!response.parsed_output) throw new Error('empty response');
  return response.parsed_output;
}

const ENDPOINTS = {
  deepseek: { url: 'https://api.deepseek.com/chat/completions', key: 'deepseekKey', model: 'deepseekModel', json: true },
  nvidia: { url: 'https://integrate.api.nvidia.com/v1/chat/completions', key: 'nvidiaKey', model: 'nvidiaModel', json: false },
};
async function viaOpenAICompatible(provider, system, user) {
  const ep = ENDPOINTS[provider];
  const body = { model: settings.get(ep.model), messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.7, max_tokens: 4000 };
  if (ep.json) body.response_format = { type: 'json_object' };
  const r = await fetch(process.env[`${provider.toUpperCase()}_URL`] || ep.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.get(ep.key)}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 300)}`);
  const content = JSON.parse(text)?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content) throw new Error('empty response');
  return extractJson(content);
}
// models sometimes wrap JSON in ``` fences, add prose, or (reasoning models) a <think> block
function extractJson(text) {
  const t = text.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^```(?:json)?\s*|\s*```$/gm, '').trim();
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('no JSON in response');
  return JSON.parse(t.slice(a, b + 1));
}

// validate / clean any provider's output into the exact shape the studio expects
const str = (v, max = 200) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');
const hex = (v, d) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : d);
export function normalize(d) {
  const types = ['intro', 'features', 'offer', 'steps', 'cta'];
  const scenes = (Array.isArray(d?.scenes) ? d.scenes : []).filter((s) => s && types.includes(s.type)).slice(0, 8).map((s) => ({
    type: s.type, title: str(s.title, 80), subtitle: str(s.subtitle, 140),
    items: (Array.isArray(s.items) ? s.items : []).filter((it) => it && (str(it.text) || str(it.icon))).slice(0, 6).map((it) => ({ icon: str(it.icon, 16), text: str(it.text, 60) })),
    price: str(s.price, 30), badge: str(s.badge, 40), button: str(s.button, 40), link: str(s.link, 80), voiceover: str(s.voiceover, 400),
  }));
  if (scenes.length < 2) throw new Error('too few scenes');
  return {
    brand: { name: str(d?.brand?.name, 60), tagline: str(d?.brand?.tagline, 120) },
    style: ['glass', 'keynote', 'neon', 'ink'].includes(d?.style) ? d.style : 'glass',
    colors: { primary: hex(d?.colors?.primary, '#FF8A1F'), secondary: hex(d?.colors?.secondary, '#38BDF8') },
    scenes,
  };
}

// Simple offline fallback: builds a sensible script from the description text.
export function template(desc) {
  const words = desc.trim().split(/\s+/);
  const name = (desc.match(/(?:اسم(?:ه|ها)?|شركة|متجر|مطعم)\s+([^\s،,.]+)/) || [])[1] || words.slice(0, 2).join(' ');
  const prices = desc.match(/(\$\s?\d[\d,.]*|\d[\d,.]*\s?(?:\$|دولار|د\.ع|دينار))/g) || [];
  const link = (desc.match(/[a-z0-9-]+\.(?:com|net|store|org|io|iq|app)\b/i) || [''])[0];
  const blank = { items: [], price: '', badge: '', button: '', link: '' };
  const scenes = [
    { ...blank, type: 'intro', title: name, subtitle: words.slice(0, 8).join(' '), voiceover: `${name}، ${words.slice(0, 8).join(' ')}` },
    { ...blank, type: 'features', title: 'ليش تختارنا؟', subtitle: '', items: [{ icon: '⭐', text: 'جودة عالية' }, { icon: '⚡', text: 'سرعة بالتنفيذ' }, { icon: '💰', text: 'أسعار مناسبة' }, { icon: '🤝', text: 'دعم مستمر' }], voiceover: 'جودة عالية، سرعة بالتنفيذ، وأسعار مناسبة.' },
  ];
  if (prices.length) scenes.push({ ...blank, type: 'offer', title: 'عرض خاص', subtitle: words.slice(0, 6).join(' '), price: prices[0].replace(/\s+/g, ' '), badge: 'لفترة محدودة', voiceover: `عرض خاص بسعر ${prices[0]}` });
  scenes.push({ ...blank, type: 'cta', title: 'تواصل معنا الآن', subtitle: 'ابدأ اليوم', button: 'راسلنا الآن', link, voiceover: 'تواصل معنا الآن!' });
  return { brand: { name, tagline: words.slice(0, 6).join(' ') }, style: 'glass', colors: { primary: '#FF8A1F', secondary: '#38BDF8' }, scenes };
}
