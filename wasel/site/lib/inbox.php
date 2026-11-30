<?php
/**
 * المحادثات: صاحب الحساب يشوف محادثات رقمه بواتساب، يرد مباشرة، يراسل رقم جديد،
 * ويحدد مجموعة محادثات ويرسلهم رسالة وحدة (تمشي كحملة بفاصل آمن).
 * كل مستخدم يشوف محادثات أرقامه هو بس (owned_account).
 */

/** يتأكد إن المستخدم يكدر يرسل N رسالة من هذا الرقم (اشتراك/رصيد، حد الأرقام، حد اليوم) */
function inbox_send_guard(int $uid, string $accId, int $count): void
{
    $u = user_by_id($uid);
    if (!can_send($u)) {
        json_err(message_price() > 0 ? no_balance_error() : 'انتهت فترتك التجريبية - فعّل اشتراكك من قسم الباقات', 402);
    }
    $lim = user_limits($u);
    if ($lim['numbers'] > 0) {
        $mine = wa_accounts_of($uid);
        usort($mine, fn($a, $b) => strcmp((string)($a['created_at'] ?? ''), (string)($b['created_at'] ?? '')));
        if (!in_array($accId, array_slice(array_column($mine, 'id'), 0, $lim['numbers']), true)) {
            json_err(numbers_limit_error($lim) . ' - أرسل من أرقامك الأولى', 403);
        }
    }
    if ($lim['daily'] > 0) {
        $left = max(0, $lim['daily'] - daily_used($uid));
        if ($left < $count) {
            json_err($left ? "باقي لك اليوم {$left} رسالة من {$lim['daily']} - حدد {$left} محادثات أو أقل" : daily_limit_error($lim), 429);
        }
    }
}

function inbox_acc(string $accId): array
{
    require_chats(); // المحادثات تحتاج اشتراك فعّال
    $acc = owned_account($accId);
    if (!$acc) {
        json_err('الحساب غير موجود', 404);
    }
    return $acc;
}

function inbox_valid_jid(string $j): bool
{
    return (bool)preg_match('/^\d{5,20}(:\d+)?@(s\.whatsapp\.net|lid)$/', $j);
}

/** يقرأ الطلب (JSON أو form مع ملف) */
function inbox_input(): array
{
    return !empty($_POST) || !empty($_FILES) ? $_POST : request_json();
}

/**
 * كاش المحادثات على جهة الموقع: نخزّن آخر نسخة ناجحة من المحرك،
 * فلو المحرك وقع/يعيد التشغيل تبقى المحادثات القديمة ظاهرة بدل رسالة خطأ.
 */
function inbox_cache_file(string $accId, string $kind): string
{
    return DATA_DIR . '/inbox_cache/' . preg_replace('/[^\w-]/', '', $accId) . '-' . $kind . '.json';
}
function inbox_cache_save(string $accId, string $kind, array $data): void
{
    $dir = DATA_DIR . '/inbox_cache';
    if (!is_dir($dir)) {
        @mkdir($dir, 0775, true);
    }
    @file_put_contents(inbox_cache_file($accId, $kind), json_encode($data, JSON_UNESCAPED_UNICODE));
}
function inbox_cache_load(string $accId, string $kind): ?array
{
    $f = inbox_cache_file($accId, $kind);
    if (!is_file($f)) {
        return null;
    }
    $d = json_decode((string)@file_get_contents($f), true);
    return is_array($d) ? ['data' => $d, 'at' => @filemtime($f) ?: time()] : null;
}

/** يستنتج سبب عدم فتح محادثات رقم + الحل، من نتيجة التشخيص */
function inbox_diag_cause(array $diag, array $ib, int $ibSt, int $ms, array $health = [], ?bool $inEngine = null, ?string $engineStatus = null): array
{
    $healthUp = !empty($health['ok']);
    $hv = (int)($health['version'] ?? 0);
    $hup = (int)($health['uptime_sec'] ?? 0);
    $hmem = (int)($health['mem_mb'] ?? 0);
    // الكشف الحاسم: المحرك شغّال بس هذا الرقم مو بقائمته الحية = جلسته مكسورة/مو مربوط فعلاً
    if ($healthUp && $inEngine === false) {
        return ['الرقم مو مربوط فعلياً بالمحرك (موجود بالموقع بس جلسته بواتساب مكسورة أو انقطعت)',
            'الحل المضمون: من «أرقامي» احذف هذا الرقم، ثم «أضف رقم» وامسح رمز QR من واتساب (الأجهزة المرتبطة) من جديد. بعدها يشتغل مثل باقي الأرقام.'];
    }
    if ($healthUp && $inEngine === true && $engineStatus && $engineStatus !== 'connected') {
        $stMap = ['qr' => 'ينتظر مسح QR', 'connecting' => 'يحاول يتصل', 'closed' => 'منقطع', 'idle' => 'متوقف'];
        return ['الرقم مربوط بس مو متصل بواتساب (الحالة: ' . ($stMap[$engineStatus] ?? $engineStatus) . ')',
            'من «أرقامي» افتح الرقم وأعد ربطه - امسح رمز QR من واتساب ← الأجهزة المرتبطة. لو ما ينفع، احذفه وأضفه من جديد.'];
    }
    if (empty($diag['ok'])) {
        // نميّز: محرك متوقف تماماً، محرك يكرش (ذاكرة/إقلاع متكرر)، أو محرك نسخة قديمة
        if (!$healthUp) {
            return ['المحرك متوقف أو يعيد التشغيل حالياً (ما يرد على الفحص ولا على جلب المحادثات)',
                'افتح install.php: لو الحالة «متوقف» اضغط Restart من Setup Node.js App وتأكد «Run NPM Install». ولو يرجع يتوقف كل شوية فهو يكرش - غالباً ضغط ذاكرة (RAM)، كلّمنا نطفي سحب السجل الكامل.'];
        }
        if ($hv && $hv < 21) {
            return ["المحرك المرفوع نسخة قديمة (نسخة {$hv}) - ما يعرف نظام الفحص",
                'ارفع ملفات المحرك الجديدة (خصوصاً wasel-engine/engine.mjs) ثم اضغط Restart من Setup Node.js App.'];
        }
        if ($hup > 0 && $hup < 90) {
            return ["المحرك شغّال بس يشتغل من {$hup} ثانية فقط" . ($hmem ? " (الذاكرة {$hmem} م.ب)" : ''),
                'إمّا رسترته للتو (طبيعي - انتظر دقيقة وجرّب)، أو يكرش ويعيد التشغيل. لو تتكرر الرسالة كل ما تفتح الرقم فهو يكرش - شوف «آخر أخطاء المحرك» تحت، أو ملف wasel-engine/engine-errors.log، وابعثهن للدعم.'];
        }
        return ['المحرك يرد على الصحة بس مو على هذا الرقم - غالباً مشغول لحظة',
            'جرّب بعد دقيقة. لو استمر، افتح install.php وتأكد المحرك «شغّال» ونسخته حديثة.'];
    }
    $up = (int)($diag['uptime_sec'] ?? 0);
    $mem = (int)($diag['mem_mb'] ?? 0);
    if ($up > 0 && $up < 90) {
        return ["المحرك أعاد التشغيل قبل {$up} ثانية" . ($mem ? " (الذاكرة {$mem} م.ب)" : ''),
            $mem > 450 ? 'غالباً ضغط ذاكرة بسبب سحب كل السجل - ارفع خطة الاستضافة (RAM) أو قلّل الأرقام، أو كلّمنا نطفي سحب السجل الكامل.' : 'انتظر دقيقة لين يستقر المحرك ثم جرّب.'];
    }
    if (empty($diag['registered'])) {
        return ['الرقم مو مربوط بالمحرك', 'من «أرقامي» احذف الرقم وأعد ربطه (امسح QR من جديد).'];
    }
    if (empty($diag['connected'])) {
        $stMap = ['qr' => 'ينتظر مسح QR', 'connecting' => 'يحاول يتصل', 'closed' => 'انقطع', 'idle' => 'متوقف'];
        $s = $stMap[$diag['status'] ?? ''] ?? ($diag['status'] ?? 'غير متصل');
        return ["الرقم غير متصل بواتساب (الحالة: {$s})", 'من «أرقامي» افتح الرقم وأعد ربطه - امسح رمز QR من واتساب ← الأجهزة المرتبطة.'];
    }
    if (!empty($diag['syncing']) || $ibSt === 0) {
        $h = (int)($diag['hist_total'] ?? 0);
        return ["الرقم متصل بس المحرك يسحب سجله الآن" . ($h ? " (عالج {$h} رسالة لحد الآن)" : '') . ($ibSt === 0 ? " - الجلب تجاوز المهلة ({$ms}ms)" : ''),
            'انتظر دقيقة-دقيقتين (السحب الأول للسجل الكامل ياخذ وقت حسب حجم محادثاتك)، وراح تنعرض لحالها.'];
    }
    if (!empty($ib['ok'])) {
        $n = isset($ib['chats']) ? count($ib['chats']) : 0;
        return $n > 0 ? ["يشتغل الآن ✓ ({$n} محادثة)", 'لو ما تظهر، حدّث الصفحة.']
            : ['الرقم متصل بس ماكو محادثات محفوظة بعد', 'المحادثات تنضاف مع أول رسالة توصلك أو ترسلها. لو تريد السجل القديم، أعد ربط الرقم.'];
    }
    return ['رد غير متوقع من المحرك: ' . mb_substr((string)($ib['error'] ?? '—'), 0, 80),
        'جرّب بعد دقيقة، ولو استمر ارفع المحرك الجديد وRestart.'];
}

function inbox_routes(): array
{
    return [
        // قائمة المحادثات
        ['GET', '#^/api/inbox/([\w-]+)$#', function ($accId) {
            inbox_acc($accId);
            $r = engine_json('GET', '/accounts/' . rawurlencode($accId) . '/inbox', null, 20);
            $st = $r['_status'] ?? 503;
            unset($r['_status']);
            if ($st === 200 && !empty($r['ok'])) {
                inbox_cache_save($accId, 'list', $r);
                json_out($r, 200);
            }
            // المحرك غير متصل: نرجّع آخر نسخة محفوظة حتى تبقى المحادثات ظاهرة (قراءة فقط)
            $cache = inbox_cache_load($accId, 'list');
            if ($cache && !empty($cache['data']['chats'])) {
                json_out($cache['data'] + ['offline' => true, 'cached_at' => $cache['at']], 200);
            }
            json_out($r, $st === 200 ? 200 : $st);
        }],
        // تشخيص رقم: ليش محادثاته ما تفتح؟ (يجمع حالة المحرك والرقم وتوقيت الجلب)
        ['GET', '#^/api/inbox/([\w-]+)/diag$#', function ($accId) {
            inbox_acc($accId);
            $health = engine_json('GET', '/health', null, 6);
            $diag = engine_json('GET', '/accounts/' . rawurlencode($accId) . '/diag', null, 8);
            // هل الرقم موجود فعلاً بقائمة المحرك الحية؟ وبأي حالة؟ (الكشف الحاسم)
            $live = engine_accounts();
            $inEngine = isset($live[$accId]);
            $engineStatus = $live[$accId]['status'] ?? null;
            $t = microtime(true);
            $ib = engine_json('GET', '/accounts/' . rawurlencode($accId) . '/inbox', null, 22);
            $ms = (int)round((microtime(true) - $t) * 1000);
            $ibSt = $ib['_status'] ?? 0;
            $cache = inbox_cache_load($accId, 'list');
            // نستنتج السبب والحل
            [$cause, $fix] = inbox_diag_cause($diag, $ib, $ibSt, $ms, $health, $inEngine, $engineStatus);
            // لو فحص الرقم ما اشتغل (محرك قديم) بس الصحة شغّالة، نعبّي من health
            if (empty($diag['ok']) && !empty($health['ok'])) {
                $diag = ['ok' => false, 'version' => $health['version'] ?? null,
                    'uptime_sec' => $health['uptime_sec'] ?? null, 'mem_mb' => $health['mem_mb'] ?? null];
            }
            json_out(['ok' => true, 'diag' => $diag, 'diag_ok' => !empty($diag['ok']),
                'engine_up' => !empty($health['ok']), 'engine_version' => $health['version'] ?? null,
                'engine_uptime' => $health['uptime_sec'] ?? null, 'engine_mem' => $health['mem_mb'] ?? null,
                'in_engine' => $inEngine, 'engine_status' => $engineStatus,
                'recent_errors' => is_array($diag['recent_errors'] ?? null) ? array_slice($diag['recent_errors'], -8) : [],
                'engine_heap' => $diag['heap_mb'] ?? null,
                'inbox_ok' => !empty($ib['ok']), 'inbox_status' => $ibSt, 'inbox_ms' => $ms,
                'inbox_error' => $ib['error'] ?? null, 'inbox_chats' => isset($ib['chats']) ? count($ib['chats']) : 0,
                'has_cache' => (bool)$cache, 'cache_chats' => $cache ? count($cache['data']['chats'] ?? []) : 0,
                'cause' => $cause, 'fix' => $fix]);
        }],
        // رسائل محادثة (since = الجديدة بس، read = علّمها مقروءة)
        ['GET', '#^/api/inbox/([\w-]+)/chat$#', function ($accId) {
            inbox_acc($accId);
            $jid = (string)($_GET['jid'] ?? '');
            if (!inbox_valid_jid($jid)) {
                json_err('محادثة غير صالحة');
            }
            $since = (int)($_GET['since'] ?? 0);
            $q = http_build_query(['jid' => $jid, 'since' => $since, 'read' => !empty($_GET['read']) ? '1' : '0']);
            $r = engine_json('GET', '/accounts/' . rawurlencode($accId) . '/inbox/chat?' . $q, null, 20);
            $st = $r['_status'] ?? 503;
            unset($r['_status']);
            $ck = 'chat-' . substr(md5($jid), 0, 16);
            if ($st === 200 && !empty($r['ok'])) {
                if ($since === 0) {
                    inbox_cache_save($accId, $ck, $r); // نخزّن المحادثة كاملة لأول تحميل
                }
                json_out($r, 200);
            }
            // المحرك غير متصل: نرجّع آخر نسخة محفوظة من المحادثة (قراءة فقط)
            $cache = $since === 0 ? inbox_cache_load($accId, $ck) : null;
            if ($cache && !empty($cache['data']['messages'])) {
                json_out($cache['data'] + ['offline' => true, 'cached_at' => $cache['at']], 200);
            }
            json_out($r, $st === 200 ? 200 : $st);
        }],
        // صورة/صوت/فيديو/ملف من رسالة
        ['GET', '#^/api/inbox/([\w-]+)/media$#', function ($accId) {
            inbox_acc($accId);
            $jid = (string)($_GET['jid'] ?? '');
            $mid = (string)($_GET['mid'] ?? '');
            if (!inbox_valid_jid($jid) || !preg_match('/^[A-Za-z0-9_-]{1,80}$/', $mid)) {
                json_err('طلب غير صالح');
            }
            [$st, $body] = engine_request('GET', '/accounts/' . rawurlencode($accId) . '/inbox/media?' . http_build_query(['jid' => $jid, 'mid' => $mid]), null, 60);
            if ($st !== 200 || !is_string($body)) {
                json_err(is_array($body) ? ($body['error'] ?? 'تعذر التحميل') : 'تعذر التحميل - تأكد إن الرقم متصل', 404);
            }
            $f = finfo_buffer(finfo_open(FILEINFO_MIME_TYPE), $body) ?: 'application/octet-stream';
            // صور/صوت/فيديو تنعرض، وأي شي ثاني ينزل كملف (حماية من ملفات HTML وغيرها)
            $inline = (bool)preg_match('#^(image/(jpeg|png|gif|webp)|audio/|video/)#', $f);
            header('Content-Type: ' . ($inline ? $f : 'application/octet-stream'));
            header('Content-Disposition: ' . ($inline ? 'inline' : 'attachment; filename="file"'));
            header('Cache-Control: private, max-age=86400');
            header('X-Content-Type-Options: nosniff');
            echo $body;
            exit;
        }],
        // رد على محادثة أو مراسلة رقم جديد
        ['POST', '#^/api/inbox/([\w-]+)/send$#', function ($accId) {
            inbox_acc($accId);
            $uid = uid();
            $d = inbox_input();
            $text = trim((string)($d['text'] ?? ''));
            if (mb_strlen($text) > 4000) {
                json_err('الرسالة طويلة جداً (الحد 4000 حرف)');
            }
            $payload = [];
            $jid = (string)($d['jid'] ?? '');
            if ($jid !== '') {
                if (!inbox_valid_jid($jid)) {
                    json_err('محادثة غير صالحة');
                }
                $payload['jid'] = $jid;
            } else {
                $cc = valid_country_code((string)($d['country_code'] ?? '')) ? (string)$d['country_code'] : default_country_code();
                $phone = apply_country_code(preg_replace('/\D/', '', (string)($d['phone'] ?? '')), $cc);
                if (strlen($phone) < 8) {
                    json_err('اكتب رقم صحيح');
                }
                $payload['phone'] = $phone;
            }
            $media = read_upload_media();
            if ($text === '' && !$media) {
                json_err('اكتب رسالة أو أرفق ملف');
            }
            inbox_send_guard($uid, $accId, 1);
            $payload['text'] = with_trial_footer($uid, $text);
            $payload['media'] = $media;
            $r = engine_json('POST', '/accounts/' . rawurlencode($accId) . '/inbox/send', $payload, 90);
            $st = $r['_status'] ?? 503;
            unset($r['_status']);
            json_out($r, $st === 200 ? 200 : $st);
        }],
        // رسالة وحدة لمجموعة محادثات محددة (تمشي كحملة بفاصل حتى ما ينحظر الرقم)
        ['POST', '#^/api/inbox/([\w-]+)/broadcast$#', function ($accId) {
            inbox_acc($accId);
            $uid = uid();
            $d = inbox_input();
            $jids = $d['jids'] ?? [];
            if (is_string($jids)) {
                $jids = json_decode($jids, true) ?: [];
            }
            $jids = array_values(array_unique(array_filter(array_map('strval', (array)$jids), 'inbox_valid_jid')));
            if (!$jids) {
                json_err('حدد محادثة وحدة على الأقل');
            }
            if (count($jids) > 3000) {
                json_err('الحد 3000 محادثة بالمرة');
            }
            $text = trim((string)($d['text'] ?? ''));
            $media = read_upload_media();
            if ($text === '' && !$media) {
                json_err('اكتب رسالة أو أرفق ملف');
            }
            if (mb_strlen($text) > 4000) {
                json_err('الرسالة طويلة جداً (الحد 4000 حرف)');
            }
            inbox_send_guard($uid, $accId, count($jids));
            $delay = max(3, min(600, (int)($d['delay'] ?? DEFAULT_DELAY)));
            // ما نحتاج فحص واتساب: هذول محادثات موجودة أصلاً
            $r = engine_send_campaign($accId, $jids, with_trial_footer($uid, $text), $media, $delay, DEFAULT_MEDIA_DELAY, null, 'inbox', false, poll_from_post($uid));
            $st = $r['_status'] ?? 503;
            unset($r['_status']);
            json_out($r, $st === 200 ? 200 : ($st === 0 ? 503 : $st));
        }],
    ];
}
