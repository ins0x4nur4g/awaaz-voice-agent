// Minimal streaming Gemini client for the Awaaz voice agent.
// Free tier friendly: uses streamGenerateContent over SSE and surface function calls.

const API_BASE = "https://generativelanguage.googleapis.com/v1beta";

export function geminiFromEnv(env = process.env) {
  const apiKey = env.GEMINI_API_KEY;
  const model = env.GEMINI_MODEL || "gemini-2.5-flash";
  return createGeminiClient({ apiKey, model });
}

export function createGeminiClient({ apiKey, model = "gemini-2.5-flash", fetchImpl = fetch }) {
  if (!apiKey) throw new Error("GEMINI_API_KEY missing");

  function contentsFrom(history) {
    // history: [{ role: 'user'|'model', parts: [{text}|{functionCall}|{functionResponse}] }]
    return history.map((h) => ({ role: h.role, parts: h.parts }));
  }

  // Async-iterates text deltas; yields {text} chunks and terminal {functionCalls}.
  async function* stream({ contents, systemPrompt, tools }) {
    const body = {
      contents: contentsFrom(contents),
      systemInstruction: { parts: [{ text: systemPrompt }] },
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 300,
      },
    };
    if (tools) body.tools = [{ functionDeclarations: tools }];

    const res = await fetchImpl(
      `${API_BASE}/models/${model}:streamGenerateContent?alt=sse`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      }
    );
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`gemini ${res.status} ${detail.slice(0, 200)}`);
    }

    const functionCalls = [];
    let buffer = "";
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        let chunk;
        try {
          chunk = JSON.parse(payload);
        } catch {
          continue;
        }
        const parts = chunk?.candidates?.[0]?.content?.parts || [];
        for (const part of parts) {
          if (part.text) yield { text: part.text };
          if (part.functionCall) functionCalls.push(part.functionCall);
        }
      }
    }
    if (functionCalls.length) yield { functionCalls };
  }

  return { model, stream };
}

// Split streamed text into TTS-friendly token messages. Never trims spaces;
// collapses only control characters that TTS would choke on.
export function sanitizeForTts(text) {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
}
