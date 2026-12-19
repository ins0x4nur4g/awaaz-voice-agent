// Free, keyless tools for the Awaaz voice agent.

const UA = { "User-Agent": "AwaazVoiceAgent/1.0" };

async function fetchJson(url, timeoutMs = 8000) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`upstream ${res.status}`);
  return res.json();
}

// Open-Meteo geocoding + forecast. No API key required.
export async function get_weather(args) {
  const place = String(args.location || "").trim();
  if (!place) return { error: "missing location" };
  const geo = await fetchJson(
    `https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=${encodeURIComponent(place)}`
  );
  const hit = geo.results && geo.results[0];
  if (!hit) return { error: `could not find place ${place}` };
  const wx = await fetchJson(
    `https://api.open-meteo.com/v1/forecast?latitude=${hit.latitude}&longitude=${hit.longitude}` +
      `&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&forecast_days=2&timezone=auto`
  );
  const c = wx.current || {};
  return {
    place: hit.name,
    country: hit.country,
    temperature_c: c.temperature_2m,
    humidity_percent: c.relative_humidity_2m,
    wind_kph: c.wind_speed_10m,
    weather_code: c.weather_code,
    today_max_c: (wx.daily && wx.daily.temperature_2m_max || [])[0],
    today_min_c: (wx.daily && wx.daily.temperature_2m_min || [])[0],
  };
}

// Google News RSS. No API key required. Returns plain titles with sources.
export async function get_news(args) {
  const topic = String(args.topic || "top stories").trim();
  const res = await fetch(
    `https://news.google.com/rss/search?q=${encodeURIComponent(topic)}&hl=en-IN&gl=IN&ceid=IN:en`,
    { headers: UA, signal: AbortSignal.timeout(8000) }
  );
  if (!res.ok) throw new Error(`upstream ${res.status}`);
  const xml = await res.text();
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) && items.length < 6) {
    const block = m[1];
    const pick = (tag) => {
      const t = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(block);
      if (!t) return "";
      return t[1]
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
        .trim();
    };
    const title = pick("title");
    const source = pick("source");
    if (title) items.push({ title, source, published: pick("pubDate") });
  }
  return { topic, headlines: items.map((i) => ({ title: i.title, source: i.source })) };
}

// Current time via the timezone the session reports (defaults to Asia/Kolkata).
export async function get_time(args) {
  const tz = String(args.timezone || "Asia/Kolkata");
  try {
    const now = new Date();
    const s = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz, weekday: "long", day: "numeric", month: "long",
      hour: "numeric", minute: "2-digit", hour12: true,
    }).format(now);
    return { timezone: tz, now: s };
  } catch {
    return { error: `unknown timezone ${tz}` };
  }
}

export const TOOL_FUNCS = { get_weather, get_news, get_time };

// Gemini function-declaration schema for the same tools.
export const TOOL_DECLARATIONS = [
  {
    name: "get_weather",
    description: "Current weather and today's high/low for a city or place",
    parameters: {
      type: "OBJECT",
      properties: { location: { type: "STRING", description: "City or place name" } },
      required: ["location"],
    },
  },
  {
    name: "get_news",
    description: "Recent news headlines on a topic",
    parameters: {
      type: "OBJECT",
      properties: { topic: { type: "STRING", description: "Topic, person, place or sport to search news for" } },
      required: ["topic"],
    },
  },
  {
    name: "get_time",
    description: "Current date and time in a place's timezone",
    parameters: {
      type: "OBJECT",
      properties: { timezone: { type: "STRING", description: "IANA timezone such as Asia/Kolkata" } },
    },
  },
];
