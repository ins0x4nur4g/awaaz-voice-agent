import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { buildApp } from "../src/server.js";
import { createSession, mapTtsLang, splitSpokenChunks } from "../src/session.js";
import { sanitizeForTts } from "../src/gemini.js";
import { awaazTwiml } from "../src/twiml.js";
import { get_time } from "../src/tools.js";

// Fake Gemini: scripted stream of text deltas and optional function calls.
// Fake Gemini: one scripted stream per call (hop-aware).
function fakeGemini(scripts) {
  const queue = Array.isArray(scripts[0]) ? scripts : [scripts];
  return {
    async *stream() {
      const script = queue.shift() || [];
      for (const step of script) {
        if (step.delayMs) await new Promise((r) => setTimeout(r, step.delayMs));
        if (step.text) yield { text: step.text };
        if (step.functionCalls) yield { functionCalls: step.functionCalls };
      }
    },
  };
}

function collectSession(gemini) {
  const sent = [];
  const session = createSession({
    callInfo: { callSid: "CA1", customParameters: {} },
    gemini,
    send: (s) => sent.push(JSON.parse(s)),
    log: () => {},
  });
  return { session, sent };
}

const textOf = (sent) => sent.filter((m) => m.type === "text").map((m) => m.token).join("");

test("final prompt streams text tokens and ends with last:true", async () => {
  const { session, sent } = collectSession(
    fakeGemini([{ text: "Aap " }, { text: "kaise " }, { text: "hain?" }])
  );
  await session.handlePrompt({ type: "prompt", voicePrompt: "hello", lang: "en-IN", last: true });
  const texts = sent.filter((m) => m.type === "text");
  assert.equal(textOf(sent), "Aap kaise hain?");
  assert.equal(texts[texts.length - 1].last, true);
  assert.ok(texts.every((t) => t.interruptible === true));
});

test("interim prompt (last:false) is ignored", async () => {
  const { session, sent } = collectSession(fakeGemini([{ text: "hi" }]));
  await session.handlePrompt({ type: "prompt", voicePrompt: "par", last: false });
  await session.handlePrompt({ type: "prompt", voicePrompt: "party kab hai", lang: "en-IN", last: true });
  assert.equal(textOf(sent), "hi");
});

test("interrupt aborts the stream and stops further tokens", async () => {
  const { session, sent } = collectSession(
    fakeGemini([{ text: "pehla ", delayMs: 0 }, { text: "doosra ", delayMs: 60 }, { text: "teesra", delayMs: 150 }, { text: " chautha" }])
  );
  const p = session.handlePrompt({ type: "prompt", voicePrompt: "bolo", lang: "en-IN", last: true });
  await new Promise((r) => setTimeout(r, 90)); // after the first held token flushed
  session.handleInterrupt();
  await p;
  const joined = textOf(sent);
  assert.ok(joined.startsWith("pehla"));
  assert.ok(!joined.includes("teesra"));
  assert.ok(!sent.some((m) => m.type === "text" && m.last === true));
});

test("function call hop runs the tool and answers from its result", async () => {
  const { session, sent } = collectSession(
    fakeGemini([
      [{ functionCalls: [{ name: "get_time", args: { timezone: "Asia/Kolkata" } }] }],
      [{ text: "Abhi " }, { text: "subah ke nau baje hain." }],
    ])
  );
  await session.handlePrompt({ type: "prompt", voicePrompt: "time kya hua", lang: "en-IN", last: true });
  const joined = textOf(sent);
  assert.ok(joined.startsWith("Abhi"));
  assert.ok(sent.some((m) => m.type === "text" && m.last === true));
});

test("unknown tool is answered with an error result, session survives", async () => {
  const { session, sent } = collectSession(
    fakeGemini([
      [{ functionCalls: [{ name: "no_such_tool", args: {} }] }],
      [{ text: "Wapas bol dijiye." }],
    ])
  );
  await session.handlePrompt({ type: "prompt", voicePrompt: "x", lang: "en-IN", last: true });
  assert.equal(textOf(sent), "Wapas bol dijiye.");
});

test("dtmf # ends the session with handoff data", () => {
  const { session, sent } = collectSession(fakeGemini([]));
  session.handleDtmf({ type: "dtmf", digit: "#" });
  const end = sent.find((m) => m.type === "end");
  assert.ok(end);
  assert.ok(JSON.parse(end.handoffData).reasonCode === "caller-ended");
});

test("tts language mapping follows the caller's detected language", () => {
  assert.equal(mapTtsLang("hi-IN"), "hi-IN");
  assert.equal(mapTtsLang("en-IN"), "en-IN");
  assert.equal(mapTtsLang("en-US"), "en-US");
  assert.equal(mapTtsLang("mr-IN"), "mr-IN");
  assert.equal(mapTtsLang(undefined), null);
});

test("long replies split on sentence boundaries without losing words", () => {
  const long = "Yeh pehla vaakya hai. Yeh doosra vaakya hai jo thoda lamba hai aur chalta rehta hai. Teesra. ".repeat(3);
  const chunks = splitSpokenChunks(long, 60);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.join(" ").replace(/\s+/g, " ").trim(), long.replace(/\s+/g, " ").trim());
  assert.ok(chunks.every((c) => c.length <= 70));
});

test("sanitizeForTts strips control characters only", () => {
  assert.equal(sanitizeForTts("a\u0007b\u0000c"), "abc");
  assert.equal(sanitizeForTts("Sachin's 100"), "Sachin's 100");
});

test("twiml endpoint returns ConversationRelay with wss url", async () => {
  const { app } = buildApp({ wssUrl: "wss://awaaz.example.com/ws", authToken: "", gemini: fakeGemini([]) });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const res = await fetch(`http://127.0.0.1:${port}/incoming`, { method: "POST" });
  const body = await res.text();
  assert.match(res.headers.get("content-type"), /xml/);
  assert.ok(body.includes("<ConversationRelay"));
  assert.ok(body.includes('url="wss://awaaz.example.com/ws"'));
  assert.ok(body.includes('turnDetection="true"'));
  server.close();
});

test("health endpoint answers", async () => {
  const { app } = buildApp({ wssUrl: "wss://x/ws", authToken: "", gemini: fakeGemini([]) });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const res = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal((await res.json()).agent, "awaaz");
  server.close();
});

test("follow-up turn keeps context: model reply is remembered", async () => {
  const seen = [];
  const gemini = {
    async *stream({ contents }) {
      seen.push(contents.map((c) => c.role + ":" + c.parts.map((p) => p.text || "[call]").join("|")).join(" ;; "));
      if (seen.length === 1) yield { text: "Aap Pune mein hain." };
      else yield { text: "Pune mein abhi mausam accha hai." };
    },
  };
  const { session, sent } = collectSession(gemini);
  await session.handlePrompt({ type: "prompt", voicePrompt: "main Pune mein hoon", lang: "en-IN", last: true });
  await session.handlePrompt({ type: "prompt", voicePrompt: "mausam kaisa hai?", lang: "hi-IN", last: true });
  assert.ok(seen[1].includes("model:Aap Pune mein hain."), "second call must include the first model reply");
  const texts = sent.filter((m) => m.type === "text").map((m) => m.token).join("");
  assert.ok(texts.includes("mausam accha hai"));
});
