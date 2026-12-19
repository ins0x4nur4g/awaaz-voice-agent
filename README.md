# Awaaz: the internet, over a phone call

**Track 1 — The Voice AI Agent.** Awaaz is a Hinglish voice assistant for people
who cannot use a screen right now: the visually impaired, drivers, anyone whose
phone is a phone. Call the number, ask in Hindi, English or Hinglish, and get
spoken answers: news, weather, time, and open questions.

Built on Twilio ConversationRelay: Twilio handles STT, TTS, barge-in and turn
detection; Awaaz owns the brain. A Gemini free-tier model streams spoken-sized
replies over the ConversationRelay WebSocket, with keyless tools:

- `get_weather` — Open-Meteo geocoding + forecast (no API key)
- `get_news` — Google News RSS (no API key)
- `get_time` — Intl timezones

## Architecture

```
Caller (PSTN) <-> Twilio <Connect><ConversationRelay> <-> wss://host/ws (this server)
                                                        |-> Gemini 2.5 Flash (free tier, SSE streaming)
                                                        |-> tools.js (keyless web tools)
```

- `src/server.js` — HTTP webhook that returns the ConversationRelay TwiML, plus the
  WebSocket server. Validates the Twilio signature on both.
- `src/session.js` — per-call session: turn handling, streamed token forwarding,
  interrupt (barge-in) cancellation, language following (`hi-IN` / `en-IN` / multi).
- `src/gemini.js` — minimal SSE streaming Gemini client with function calling.
- `src/tools.js` — keyless tools.
- `src/persona.js` — the system prompt: short spoken sentences, caller's language,
  no markdown.

## Design notes

- **Latency**: the first LLM delta is held back exactly one delta so the final
  token can carry `last: true`; everything else streams immediately.
- **Barge-in**: caller speech aborts the in-flight generation; tokens already
  spoken stand, nothing dangling is sent after the interrupt.
- **Language**: transcription is multilingual; each reply is tagged with the
  language the caller used so TTS follows them (Hindi, English, Hinglish).
- **End of call**: `#` ends politely with handoff data.

## Run

```
WSS_URL=wss://your-host/ws GEMINI_API_KEY=... TWILIO_AUTH_TOKEN=... node src/server.js
```

Point a Twilio number's voice webhook at `POST /incoming`.

## Tests

```
npm test   # 12 tests: protocol framing, barge-in, tool loop, language, TwiML, conversation context
```

## License

MIT (c) 2026 Suyash Anurag
