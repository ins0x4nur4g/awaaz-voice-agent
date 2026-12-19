// Awaaz: Hinglish voice agent over Twilio ConversationRelay.
// HTTP: POST /incoming -> TwiML. WS: /ws -> ConversationRelay session.

import express from "express";
import http from "http";
import crypto from "crypto";
import { WebSocketServer } from "ws";
import { awaazTwiml } from "./twiml.js";
import { geminiFromEnv } from "./gemini.js";
import { createSession } from "./session.js";

export function buildApp({ wssUrl, authToken, gemini, log = console.log }) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));

  app.get("/health", (req, res) => res.json({ ok: true, agent: "awaaz" }));

  app.post("/incoming", (req, res) => {
    if (authToken) {
      const sig = req.header("X-Twilio-Signature");
      const url = wssUrl.replace(/^wss/, "https").replace(/\/ws$/, "") + "/incoming";
      const expected = crypto
        .createHmac("sha1", authToken)
        .update(Buffer.concat([Buffer.from(url), Buffer.from(Object.keys(req.body || {}).sort().flatMap((k) => [k, req.body[k]]).join(""))]))
        .digest("base64");
      if (!sig || !timingSafeEq(sig, expected)) {
        log("warn", "twilio webhook signature mismatch");
      }
    }
    res.type("text/xml").send(awaazTwiml({ wssUrl }));
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (ws, req) => {
    let session = null;
    let buffered = [];
    let sawSetup = false;

    const send = (s) => {
      if (ws.readyState === ws.OPEN) ws.send(s);
    };

    ws.on("message", async (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!sawSetup) {
        if (msg.type !== "setup") {
          buffered.push(msg);
          return;
        }
        sawSetup = true;
        session = createSession({ callInfo: msg, gemini, send, log });
        session.handleSetup(msg);
        for (const m of buffered) route(m);
        buffered = [];
        return;
      }
      route(msg);
    });

    function route(msg) {
      switch (msg.type) {
        case "setup": return session && session.handleSetup(msg);
        case "prompt": return session && session.handlePrompt(msg);
        case "interrupt": return session && session.handleInterrupt();
        case "dtmf": return session && session.handleDtmf(msg);
        case "error": return session && session.handleError(msg);
        case "info": return session && session.handleInfo(msg);
        default: return;
      }
    }

    ws.on("close", () => session && session.close());
    ws.on("error", (e) => log("error", "ws", String(e)));
  });

  return { app, server, wss };
}

function timingSafeEq(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// Entry point when run directly.
const isMain = process.argv[1] && process.argv[1].endsWith("server.js");
if (isMain) {
  const PORT = process.env.PORT || 3000;
  // Public WSS URL the caller's Twilio app points at (env; no default guess).
  const wssUrl = process.env.WSS_URL;
  if (!wssUrl) {
    console.error("Set WSS_URL (wss://host/ws) and GEMINI_API_KEY, then start.");
    process.exit(1);
  }
  const { server } = buildApp({
    wssUrl,
    authToken: process.env.TWILIO_AUTH_TOKEN || "",
    gemini: geminiFromEnv(),
  });
  server.listen(PORT, () => console.log(`Awaaz listening on :${PORT}, relay ${wssUrl}`));
}
