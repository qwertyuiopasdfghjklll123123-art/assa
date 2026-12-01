<?php
// Settings for script.php. Prefer real environment variables on the server; the values here are fallbacks.
// Never commit a real key to git.
return [
    // 'deepseek' or 'nvidia'
    'provider' => getenv('AI_PROVIDER') ?: 'deepseek',

    'deepseek' => [
        'key'   => getenv('DEEPSEEK_API_KEY') ?: '',
        'url'   => getenv('DEEPSEEK_URL') ?: 'https://api.deepseek.com/chat/completions',
        'model' => getenv('DEEPSEEK_MODEL') ?: 'deepseek-chat',
        'json_mode' => true,   // DeepSeek supports response_format json_object
    ],

    'nvidia' => [
        'key'   => getenv('NVIDIA_API_KEY') ?: '',
        'url'   => getenv('NVIDIA_URL') ?: 'https://integrate.api.nvidia.com/v1/chat/completions',
        'model' => getenv('NVIDIA_MODEL') ?: 'meta/llama-3.3-70b-instruct',
        'json_mode' => false,  // not every NIM model supports it; we extract the JSON from the text instead
    ],

    // which websites may call this endpoint from the browser ('*' = any). Example: 'https://studio.example.com'
    'allow_origin' => getenv('STUDIO_ALLOW_ORIGIN') ?: '*',

    // simple protection for your API key: max requests per IP per hour
    'rate_limit_per_hour' => 20,
    'timeout_seconds' => 60,
];
