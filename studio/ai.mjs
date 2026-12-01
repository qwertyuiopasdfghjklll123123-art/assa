// Writes a promo-video script (scenes + on-screen text + voice-over) from a short business description using Claude.
// Falls back to a built-in template when no API credentials are configured or the call fails.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';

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

const SYSTEM = `You write scripts for short vertical promo videos (motion graphics) for small businesses.
Write in the language requested, in a natural, punchy marketing voice suited to Iraqi / Gulf audiences when the language is Arabic.
Structure: the first scene is "intro" (brand name + tagline), then 2-4 scenes chosen from "features", "offer" (one product/package with a price) and "steps" (how it works), and the last scene is "cta".
Keep on-screen text short: titles up to 5 words, subtitles up to 10 words, item texts up to 4 words.
Only use facts, prices, links and claims that appear in the description; never invent prices, phone numbers, guarantees or statistics. If the description has no price, do not make an offer scene with a price.
Keep the whole voice-over speakable in the requested number of seconds (about 2.3 Arabic words per second).`;

let client = null;
const haveCredentials = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE);

export async function writeScript({ description, seconds = 20, language = 'ar' }) {
  if (haveCredentials()) {
    try {
      client ??= new Anthropic();
      const response = await client.beta.messages.parse({
        model: 'claude-opus-5-5',
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default', // re-run on a fallback model if the request is declined
        output_config: { effort: 'medium', format: betaZodOutputFormat(Script) },
        system: SYSTEM,
        messages: [{ role: 'user', content: `Language: ${language === 'ar' ? 'Arabic' : 'English'}\nVideo length: ${seconds} seconds\n\nBusiness description:\n${description}` }],
      });
      if (response.stop_reason === 'refusal') throw new Error('request declined');
      if (response.parsed_output) return { source: 'ai', script: clean(response.parsed_output) };
      throw new Error('empty response');
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError) console.error('[ai] invalid API key');
      else if (error instanceof Anthropic.RateLimitError) console.error('[ai] rate limited');
      else if (error instanceof Anthropic.APIError) console.error(`[ai] API error ${error.status}: ${error.message}`);
      else console.error('[ai]', error.message);
      return { source: 'template', note: 'تعذّر الاتصال بالذكاء الاصطناعي، استخدمنا قالباً جاهزاً', script: template(description) };
    }
  }
  return { source: 'template', note: 'لم يتم إعداد مفتاح الذكاء الاصطناعي (ANTHROPIC_API_KEY)، استخدمنا قالباً جاهزاً', script: template(description) };
}

function clean(s) {
  s.scenes = s.scenes.filter((x) => x && x.type).slice(0, 8);
  for (const sc of s.scenes) sc.items = (sc.items || []).slice(0, 6);
  return s;
}

// Simple offline fallback: builds a sensible script from the description text.
function template(desc) {
  const words = desc.trim().split(/\s+/);
  const name = (desc.match(/(?:اسم(?:ه|ها)?|شركة|متجر|مطعم)\s+([^\s،,.]+)/) || [])[1] || words.slice(0, 2).join(' ');
  const prices = desc.match(/(\$\s?\d[\d,.]*|\d[\d,.]*\s?(?:\$|دولار|د\.ع|دينار))/g) || [];
  const link = (desc.match(/[a-z0-9-]+\.(?:com|net|store|org|io|iq|app)\b/i) || [''])[0];
  const scenes = [
    { type: 'intro', title: name, subtitle: words.slice(0, 8).join(' '), items: [], price: '', badge: '', button: '', link: '', voiceover: `${name}، ${words.slice(0, 8).join(' ')}` },
    { type: 'features', title: 'ليش تختارنا؟', subtitle: '', items: [{ icon: '⭐', text: 'جودة عالية' }, { icon: '⚡', text: 'سرعة بالتنفيذ' }, { icon: '💰', text: 'أسعار مناسبة' }, { icon: '🤝', text: 'دعم مستمر' }], price: '', badge: '', button: '', link: '', voiceover: 'جودة عالية، سرعة بالتنفيذ، وأسعار مناسبة.' },
  ];
  if (prices.length) scenes.push({ type: 'offer', title: 'عرض خاص', subtitle: words.slice(0, 6).join(' '), items: [], price: prices[0].replace(/\s+/g, ''), badge: 'لفترة محدودة', button: '', link: '', voiceover: `عرض خاص بسعر ${prices[0]}` });
  scenes.push({ type: 'cta', title: 'تواصل معنا الآن', subtitle: 'ابدأ اليوم', items: [], price: '', badge: '', button: 'راسلنا الآن', link, voiceover: 'تواصل معنا الآن!' });
  return { brand: { name, tagline: words.slice(0, 6).join(' ') }, style: 'glass', colors: { primary: '#FF8A1F', secondary: '#38BDF8' }, scenes };
}
