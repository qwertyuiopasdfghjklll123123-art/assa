<?php
// Video Studio — AI script endpoint in PHP (DeepSeek or NVIDIA NIM, both OpenAI-compatible chat APIs).
// POST JSON {"description": "...", "seconds": 20, "language": "ar", "provider": "deepseek|nvidia"(optional)}
// Returns JSON {"source": "ai"|"template", "note"?: "...", "script": {brand, style, colors, scenes[]}}
declare(strict_types=1);

$cfg = require __DIR__ . '/config.php';

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: ' . $cfg['allow_origin']);
header('Access-Control-Allow-Methods: POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'OPTIONS') { http_response_code(204); exit; }
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') { respond(405, ['error' => 'POST only']); }

function respond(int $code, array $data): never {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

// ---------- input ----------
$in = json_decode((string) file_get_contents('php://input', false, null, 0, 20000), true);
if (!is_array($in)) respond(400, ['error' => 'Bad JSON']);
$description = trim(mb_substr((string) ($in['description'] ?? ''), 0, 2000));
if ($description === '') respond(400, ['error' => 'اكتب وصف مشروعك أولاً']);
$seconds  = max(8, min(90, (int) ($in['seconds'] ?? 20)));
$language = (($in['language'] ?? 'ar') === 'en') ? 'en' : 'ar';
$provider = in_array($in['provider'] ?? '', ['deepseek', 'nvidia'], true) ? $in['provider'] : $cfg['provider'];

// ---------- rate limit (per IP, per hour; file based) ----------
if (!rate_ok($_SERVER['REMOTE_ADDR'] ?? 'x', (int) $cfg['rate_limit_per_hour'])) {
    respond(429, ['error' => 'طلبات كثيرة، حاول بعد قليل']);
}
function rate_ok(string $ip, int $limit): bool {
    $dir = sys_get_temp_dir() . '/studio_rl';
    if (!is_dir($dir)) @mkdir($dir, 0700, true);
    $f = $dir . '/' . hash('sha256', $ip . date('YmdH'));
    $n = (int) @file_get_contents($f) + 1;
    @file_put_contents($f, (string) $n, LOCK_EX);
    return $n <= $limit;
}

// ---------- prompt ----------
$lang = $language === 'ar' ? 'Arabic' : 'English';
$system = <<<TXT
You write scripts for short promo videos (motion graphics) for small businesses.
Write in {$lang}, in a natural, punchy marketing voice (Iraqi / Gulf friendly when Arabic).
Return ONLY one JSON object, no markdown, with exactly this shape:
{"brand":{"name":"","tagline":""},
 "style":"glass|keynote|neon|ink",
 "colors":{"primary":"#RRGGBB","secondary":"#RRGGBB"},
 "scenes":[{"type":"intro|features|offer|steps|cta","title":"","subtitle":"",
   "items":[{"icon":"one emoji","text":""}],"price":"","badge":"","button":"","link":"","voiceover":""}]}
Rules:
- First scene "intro" (brand name + tagline), then 2-4 scenes of "features", "offer" (one package with a price) or "steps", last scene "cta".
- Titles up to 5 words, subtitles up to 10 words, item texts up to 4 words; 2-6 items for features/steps.
- Only use facts, prices, links and claims found in the description. Never invent prices, phone numbers, guarantees or statistics.
  If there is no price, do not write an "offer" scene with a price.
- The whole voice-over must be speakable in about {$seconds} seconds (about 2.3 Arabic words per second).
TXT;
$user = "Video length: {$seconds} seconds\n\nBusiness description:\n{$description}";

// ---------- call the provider ----------
$p = $cfg[$provider];
if (empty($p['key'])) {
    respond(200, ['source' => 'template', 'note' => "لم يتم إعداد مفتاح {$provider}، استخدمنا قالباً جاهزاً", 'script' => template_script($description)]);
}
try {
    $script = normalize(call_ai($p, $system, $user, (int) $cfg['timeout_seconds']));
    respond(200, ['source' => 'ai', 'provider' => $provider, 'script' => $script]);
} catch (Throwable $e) {
    error_log('[studio] ' . $provider . ': ' . $e->getMessage());
    respond(200, ['source' => 'template', 'note' => 'تعذّر الاتصال بالذكاء الاصطناعي، استخدمنا قالباً جاهزاً', 'script' => template_script($description)]);
}

function call_ai(array $p, string $system, string $user, int $timeout): array {
    $body = [
        'model' => $p['model'],
        'messages' => [['role' => 'system', 'content' => $system], ['role' => 'user', 'content' => $user]],
        'temperature' => 0.7,
        'max_tokens' => 4000,
    ];
    if (!empty($p['json_mode'])) $body['response_format'] = ['type' => 'json_object'];
    $ch = curl_init($p['url']);
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => $timeout,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Accept: application/json', 'Authorization: Bearer ' . $p['key']],
        CURLOPT_POSTFIELDS => json_encode($body, JSON_UNESCAPED_UNICODE),
    ]);
    $raw = curl_exec($ch);
    $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err = curl_error($ch);
    curl_close($ch);
    if ($raw === false) throw new RuntimeException('network: ' . $err);
    if ($code < 200 || $code >= 300) throw new RuntimeException("HTTP {$code}: " . mb_substr((string) $raw, 0, 300));
    $res = json_decode((string) $raw, true);
    $text = $res['choices'][0]['message']['content'] ?? '';
    if (!is_string($text) || $text === '') throw new RuntimeException('empty response');
    return extract_json($text);
}

// models sometimes wrap JSON in ``` fences or add text (and reasoning models add <think>...</think>)
function extract_json(string $text): array {
    $text = preg_replace('/<think>.*?<\/think>/s', '', $text) ?? $text;
    $text = preg_replace('/^```(?:json)?\s*|\s*```$/m', '', trim($text)) ?? $text;
    $a = strpos($text, '{'); $b = strrpos($text, '}');
    if ($a === false || $b === false || $b < $a) throw new RuntimeException('no JSON in response');
    $data = json_decode(substr($text, $a, $b - $a + 1), true);
    if (!is_array($data)) throw new RuntimeException('invalid JSON: ' . json_last_error_msg());
    return $data;
}

// ---------- validate / clean to the exact shape the studio expects ----------
function str_of($v, int $max = 200): string { return is_scalar($v) ? mb_substr(trim((string) $v), 0, $max) : ''; }
function hex_of($v, string $def): string { return is_string($v) && preg_match('/^#[0-9a-fA-F]{6}$/', $v) ? $v : $def; }
function normalize(array $d): array {
    $types = ['intro', 'features', 'offer', 'steps', 'cta'];
    $scenes = [];
    foreach (array_slice(is_array($d['scenes'] ?? null) ? $d['scenes'] : [], 0, 8) as $s) {
        if (!is_array($s) || !in_array($s['type'] ?? '', $types, true)) continue;
        $items = [];
        foreach (array_slice(is_array($s['items'] ?? null) ? $s['items'] : [], 0, 6) as $it) {
            if (is_array($it) && (str_of($it['text'] ?? '') !== '' || str_of($it['icon'] ?? '') !== '')) {
                $items[] = ['icon' => str_of($it['icon'] ?? '', 16), 'text' => str_of($it['text'] ?? '', 60)];
            }
        }
        $scenes[] = [
            'type' => $s['type'], 'title' => str_of($s['title'] ?? '', 80), 'subtitle' => str_of($s['subtitle'] ?? '', 140),
            'items' => $items, 'price' => str_of($s['price'] ?? '', 30), 'badge' => str_of($s['badge'] ?? '', 40),
            'button' => str_of($s['button'] ?? '', 40), 'link' => str_of($s['link'] ?? '', 80), 'voiceover' => str_of($s['voiceover'] ?? '', 400),
        ];
    }
    if (count($scenes) < 2) throw new RuntimeException('too few scenes');
    $style = in_array($d['style'] ?? '', ['glass', 'keynote', 'neon', 'ink'], true) ? $d['style'] : 'glass';
    return [
        'brand' => ['name' => str_of($d['brand']['name'] ?? '', 60), 'tagline' => str_of($d['brand']['tagline'] ?? '', 120)],
        'style' => $style,
        'colors' => ['primary' => hex_of($d['colors']['primary'] ?? null, '#FF8A1F'), 'secondary' => hex_of($d['colors']['secondary'] ?? null, '#38BDF8')],
        'scenes' => $scenes,
    ];
}

// ---------- offline fallback (same idea as the Node version) ----------
function template_script(string $desc): array {
    $words = preg_split('/\s+/u', trim($desc)) ?: [];
    $first = fn(int $n) => implode(' ', array_slice($words, 0, $n));
    preg_match('/(?:اسم(?:ه|ها)?|شركة|متجر|مطعم)\s+([^\s،,.]+)/u', $desc, $m);
    $name = $m[1] ?? $first(2);
    preg_match('/(\$\s?\d[\d,.]*|\d[\d,.]*\s?(?:\$|دولار|د\.ع|دينار))/u', $desc, $pm);
    preg_match('/[a-z0-9-]+\.(?:com|net|store|org|io|iq|app)\b/i', $desc, $lm);
    $blank = ['items' => [], 'price' => '', 'badge' => '', 'button' => '', 'link' => ''];
    $scenes = [
        ['type' => 'intro', 'title' => $name, 'subtitle' => $first(8), 'voiceover' => $name . '، ' . $first(8)] + $blank,
        ['type' => 'features', 'title' => 'ليش تختارنا؟', 'subtitle' => '', 'voiceover' => 'جودة عالية، سرعة بالتنفيذ، وأسعار مناسبة.',
         'items' => [['icon' => '⭐', 'text' => 'جودة عالية'], ['icon' => '⚡', 'text' => 'سرعة بالتنفيذ'], ['icon' => '💰', 'text' => 'أسعار مناسبة'], ['icon' => '🤝', 'text' => 'دعم مستمر']]] + $blank,
    ];
    if (!empty($pm[1])) $scenes[] = ['type' => 'offer', 'title' => 'عرض خاص', 'subtitle' => $first(6), 'price' => preg_replace('/\s+/u', ' ', $pm[1]), 'badge' => 'لفترة محدودة', 'voiceover' => 'عرض خاص بسعر ' . $pm[1]] + $blank;
    $scenes[] = ['type' => 'cta', 'title' => 'تواصل معنا الآن', 'subtitle' => 'ابدأ اليوم', 'button' => 'راسلنا الآن', 'link' => $lm[0] ?? '', 'voiceover' => 'تواصل معنا الآن!'] + $blank;
    return ['brand' => ['name' => $name, 'tagline' => $first(6)], 'style' => 'glass', 'colors' => ['primary' => '#FF8A1F', 'secondary' => '#38BDF8'], 'scenes' => $scenes];
}
