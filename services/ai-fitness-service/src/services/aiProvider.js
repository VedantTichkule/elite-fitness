const { config } = require('../../../shared/config');

function detectActiveProvider() {
  const pref = (config.ai.provider || 'auto').toLowerCase();
  if (pref === 'gemini' && config.ai.geminiApiKey) return 'gemini';
  if (pref === 'openai' && config.ai.openaiApiKey) return 'openai';
  if (pref === 'auto') {
    if (config.ai.geminiApiKey) return 'gemini';
    if (config.ai.openaiApiKey) return 'openai';
  }
  return null;
}

function getAiStatus() {
  const provider = detectActiveProvider();
  return {
    llmConfigured: Boolean(provider),
    provider: provider || 'algorithmic_engine',
    model: provider === 'gemini' ? config.ai.geminiModel : provider === 'openai' ? config.ai.openaiModel : 'deterministic-fitness-v1',
  };
}

async function callGemini({ systemPrompt, userPrompt, jsonMode = false }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.ai.timeoutMs);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.ai.geminiModel)}:generateContent?key=${encodeURIComponent(config.ai.geminiApiKey)}`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.4,
          ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
        },
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }
    const json = await res.json();
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error('Empty Gemini response');
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function callOpenAI({ systemPrompt, messages, jsonMode = false }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.ai.timeoutMs);
  const url = `${config.ai.openaiBaseUrl.replace(/\/$/, '')}/chat/completions`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.ai.openaiApiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: config.ai.openaiModel,
        temperature: 0.4,
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
        messages: [{ role: 'system', content: systemPrompt }, ...messages],
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`OpenAI HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }
    const json = await res.json();
    const text = json?.choices?.[0]?.message?.content;
    if (!text) throw new Error('Empty OpenAI response');
    return text;
  } finally {
    clearTimeout(timer);
  }
}

function stripJsonFences(text) {
  return text.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
}

async function generateStructured({ systemPrompt, userPrompt, schema, fallbackFn }) {
  const provider = detectActiveProvider();
  if (!provider) {
    return {
      generationMode: 'algorithmic_engine',
      provider: 'algorithmic_engine',
      fallbackReason: 'No external LLM API key configured (GEMINI_API_KEY / OPENAI_API_KEY)',
      data: await fallbackFn(),
    };
  }

  try {
    const raw =
      provider === 'gemini'
        ? await callGemini({ systemPrompt, userPrompt, jsonMode: true })
        : await callOpenAI({ systemPrompt, messages: [{ role: 'user', content: userPrompt }], jsonMode: true });

    const parsedJson = JSON.parse(stripJsonFences(raw));
    const validated = schema.safeParse(parsedJson);
    if (!validated.success) {
      throw new Error(`AI schema validation failed: ${validated.error.issues.map((i) => i.message).join(', ')}`);
    }
    return {
      generationMode: 'ai_llm',
      provider,
      fallbackReason: null,
      data: validated.data,
    };
  } catch (err) {
    return {
      generationMode: 'algorithmic_engine',
      provider: 'algorithmic_engine',
      fallbackReason: `Upstream LLM fallback (${err.message})`,
      data: await fallbackFn(),
    };
  }
}

async function generateChat({ systemPrompt, historyMessages, fallbackFn }) {
  const provider = detectActiveProvider();
  if (!provider) {
    return {
      generationMode: 'algorithmic_engine',
      provider: 'algorithmic_engine',
      fallbackReason: 'No external LLM API key configured',
      reply: await fallbackFn(),
    };
  }

  try {
    let raw;
    if (provider === 'gemini') {
      const transcript = historyMessages.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join('\n');
      raw = await callGemini({ systemPrompt, userPrompt: transcript, jsonMode: false });
    } else {
      raw = await callOpenAI({
        systemPrompt,
        messages: historyMessages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })),
        jsonMode: false,
      });
    }
    return {
      generationMode: 'ai_llm',
      provider,
      fallbackReason: null,
      reply: raw.trim(),
    };
  } catch (err) {
    return {
      generationMode: 'algorithmic_engine',
      provider: 'algorithmic_engine',
      fallbackReason: `Upstream LLM fallback (${err.message})`,
      reply: await fallbackFn(),
    };
  }
}

module.exports = { getAiStatus, generateStructured, generateChat };
