// Per-call conversation session for the Awaaz voice agent over ConversationRelay.

import { sanitizeForTts } from "./gemini.js";
import { SYSTEM_PROMPT, TOOL_INSTRUCTIONS } from "./persona.js";
import { TOOL_FUNCS, TOOL_DECLARATIONS } from "./tools.js";

const MAX_HISTORY_ITEMS = 24;

export function createSession({ callInfo, gemini, send, log = () => {} }) {
  const session = {
    callInfo,
    history: [],
    busy: false,
    aborted: null,
    closed: false,
    customParameters: (callInfo && callInfo.customParameters) || {},
    ttsLang: mapTtsLang(callInfo && callInfo.customParameters && callInfo.customParameters.defaultLang),
  };

  function wire(raw) {
    if (session.closed) return;
    send(JSON.stringify(raw));
  }

  function sayChunks(text, { interruptible = true, verbatim = false } = {}) {
    if (verbatim) {
      // Streamed LLM deltas go out untouched: Twilio concatenates token
      // messages until last:true, so internal and trailing spaces matter.
      const raw = sanitizeForTts(text);
      if (!raw) return;
      wire({
        type: "text",
        token: raw,
        last: false,
        interruptible,
        ...(session.ttsLang ? { lang: session.ttsLang } : {}),
      });
      return;
    }
    const clean = sanitizeForTts(text).trim();
    if (!clean) return;
    // Whole messages (fallbacks) split on sentence boundaries for TTS.
    const chunks = splitSpokenChunks(clean, 220);
    chunks.forEach((token, i) => {
      wire({
        type: "text",
        token,
        last: i === chunks.length - 1,
        interruptible,
        ...(session.ttsLang ? { lang: session.ttsLang } : {}),
      });
    });
  }

  function pushHistory(role, parts) {
    session.history.push({ role, parts });
    if (session.history.length > MAX_HISTORY_ITEMS) {
      session.history.splice(0, session.history.length - MAX_HISTORY_ITEMS);
    }
  }

  async function runTools(functionCalls) {
    const responses = [];
    for (const call of functionCalls) {
      const fn = TOOL_FUNCS[call.name];
      let result;
      if (!fn) {
        result = { error: `unknown tool ${call.name}` };
      } else {
        try {
          result = await fn(call.args || {});
        } catch (e) {
          result = { error: String(e && e.message || e) };
        }
      }
      log("tool", call.name, JSON.stringify(result).slice(0, 200));
      responses.push({ functionResponse: { name: call.name, response: result } });
    }
    return responses;
  }

  async function answer(userText, callerLang) {
    if (session.busy) return; // one turn at a time; interrupts cancel the running one
    session.busy = true;
    session.aborted = new AbortController();
    const ac = session.aborted;
    const lang = mapTtsLang(callerLang);
    if (lang) session.ttsLang = lang;

    try {
      pushHistory("user", [{ text: userText }]);
      let contents = session.history.slice();
      let finalText = "";

      for (let hop = 0; hop < 3; hop++) {
        const stream = gemini.stream({
          contents,
          systemPrompt: SYSTEM_PROMPT + "\n" + TOOL_INSTRUCTIONS,
          tools: TOOL_DECLARATIONS,
        });
        const parts = [];
        let calls = null;
        let held = null; // last delta held back so the final token can carry last:true
        for await (const delta of stream) {
          if (ac.signal.aborted) break;
          if (delta.text) {
            parts.push(delta.text);
            if (held !== null) {
              sayChunks(held, { interruptible: true, verbatim: true });
            }
            held = delta.text;
          }
          if (delta.functionCalls) calls = delta.functionCalls;
        }
        if (calls) {
          // Tool hop: held text was never sent; run the tools and continue.
          pushHistory("model", [...(parts.length ? [{ text: parts.join("") }] : []), ...calls]);
          const responses = await runTools(calls);
          pushHistory("user", responses);
          contents = session.history.slice();
          continue;
        }
        // Answer hop: flush the held delta as the final token.
        if (held !== null) {
          if (ac.signal.aborted) {
            // Interrupted: tokens already sent stand; no trailing last.
            held = null;
          } else {
            wire({
              type: "text",
              token: sanitizeForTts(held),
              last: true,
              interruptible: true,
              ...(session.ttsLang ? { lang: session.ttsLang } : {}),
            });
            held = null;
          }
        }
        finalText = parts.join("");
        break;
      }

      // Remember what was actually spoken, so the next turn keeps context.
      if (finalText.trim()) {
        pushHistory("model", [{ text: finalText }]);
      }

      if (!finalText.trim() && !ac.signal.aborted) {
        sayChunks("Sorry, I did not catch that clearly. Could you say it once more?");
      }
      if (ac.signal.aborted) {
        // Interrupted: the tokens already sent stand; do not send a trailing last.
        log("interrupted", "turn aborted");
      }
    } catch (e) {
      log("error", "answer failed", String(e && e.message || e));
      if (!ac.signal.aborted) {
        sayChunks("Sorry, something went wrong on my side. Please try again in a moment.");
      }
    } finally {
      session.busy = false;
    }
  }

  return {
    handleSetup(msg) {
      log("setup", msg && msg.callSid);
    },
    async handlePrompt(msg) {
      const text = msg && msg.voicePrompt;
      if (!text || !text.trim()) return;
      if (msg.last === false) return; // interim transcript; wait for the final turn
      await answer(text.trim(), msg.lang);
    },
    handleInterrupt() {
      if (session.aborted) session.aborted.abort();
    },
    handleDtmf(msg) {
      // '#' ends the call politely.
      if (msg && msg.digit === "#") {
        wire({ type: "end", handoffData: JSON.stringify({ reasonCode: "caller-ended", reason: "caller pressed #" }) });
      }
    },
    handleError(msg) {
      log("error", "relay", msg && msg.description);
    },
    handleInfo() {},
    close() {
      session.closed = true;
      if (session.aborted) session.aborted.abort();
    },
  };
}

export function mapTtsLang(bcp47) {
  if (!bcp47) return null;
  const parts = String(bcp47).split("-");
  const lang = (parts[0] || "").toLowerCase();
  const region = parts[1] ? "-" + parts[1].toUpperCase() : "";
  if (lang === "en" && !region) return "en-US";
  return lang + region;
}

export function splitSpokenChunks(text, maxLen = 220) {
  const clean = text.replace(/\s+/g, (m) => (m.includes("\n") ? " " : m)).trim();
  if (clean.length <= maxLen) return [clean];
  const chunks = [];
  const sentences = clean.match(/[^.!?।]+[.!?।]*\s*/g) || [clean];
  let cur = "";
  for (const s of sentences) {
    if ((cur + s).length > maxLen && cur) {
      chunks.push(cur.trim());
      cur = s;
    } else {
      cur += s;
    }
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}
