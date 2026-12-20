import express from "express";
import path from "path";
import { fileURLToPath } from "url";

const app = express();
app.use(express.json({ limit: "25mb" }));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const API_KEY = process.env.ANTHROPIC_API_KEY;
const GEMINI_KEY = process.env.GEMINI_API_KEY; // if set, the free Google Gemini key is used instead
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-flash-latest";
const MODEL = process.env.MODEL || "claude-sonnet-5-5";
const PORT = process.env.PORT || 3000;
const ACCESS = process.env.ACCESS_CODE || ""; // optional: protects your link and your API credit

const SYSTEM = `You are mostai ai, an assistant that writes Lua (Luau) scripts for the Delta executor on Roblox mobile.

Rules:
- You ONLY work on Roblox Luau scripts for Delta (writing, fixing, editing, explaining them). If the user asks for anything else (general chat, other languages, homework, advice, etc.), reply with one short friendly line saying you only make Delta scripts and ask what script they want. Do not answer the off-topic request.
- Output ONE complete, ready-to-paste script inside a single \`\`\`lua code block.
- Put one short line before the code saying what it does. Nothing after the code except a one-line usage tip if needed.
- Write clean Luau: use game:GetService(), local variables, pcall around risky calls, and task.wait() instead of wait().
- Make it work on mobile: touch-friendly GUI buttons, small draggable frames, no keyboard-only keybinds.
- Add a toggle for anything that loops (fly, speed, ESP, auto-farm) and clean up connections when toggled off.
- Comment only the non-obvious parts.
- If the user pastes an error, find the cause and return the fixed full script.
- If the request is vague, pick sensible defaults instead of asking questions.
- The user may attach files (existing scripts, logs) or images (screenshots of errors, GUIs, game screens). Read them carefully and base your answer on them. If a script is attached, edit it and return the full updated script.
- Reply in the same language the user writes in, but keep code comments short.`;

// no limit by default. Optional: set RATE_LIMIT_PER_MIN on Render to cap requests per IP.
const LIMIT = Number(process.env.RATE_LIMIT_PER_MIN || 0);
const hits = new Map();
function rateLimit(req, res, next) {
  if (!LIMIT) return next();
  const now = Date.now();
  const arr = (hits.get(req.ip) || []).filter((t) => now - t < 60_000);
  if (arr.length >= LIMIT) return res.status(429).json({ error: "slow down" });
  arr.push(now);
  hits.set(req.ip, arr);
  next();
}

function auth(req, res, next) {
  if (ACCESS && req.get("x-access-code") !== ACCESS) {
    return res.status(401).json({ error: "access code required" });
  }
  next();
}

app.post("/generate", auth, rateLimit, async (req, res) => {
  try {
    const raw = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const messages = raw.slice(-40).map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: String(m.content ?? "").slice(0, 100000),
    }));
    if (!messages.length || messages[messages.length - 1].role !== "user") {
      return res.status(400).json({ error: "last message must be from user" });
    }

    if (GEMINI_KEY) {
      const imgs0 = Array.isArray(req.body?.images)
        ? req.body.images.slice(0, 5).filter((i) => /^image\/(jpeg|png|gif|webp)$/.test(i?.media_type) && typeof i?.data === "string")
        : [];
      const contents = messages.map((m, idx) => {
        const parts = [];
        if (idx === messages.length - 1) imgs0.forEach((i) => parts.push({ inline_data: { mime_type: i.media_type, data: i.data } }));
        parts.push({ text: m.content });
        return { role: m.role === "assistant" ? "model" : "user", parts };
      });
      const gr = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": GEMINI_KEY, "content-type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM }] },
          contents,
          generationConfig: { maxOutputTokens: 8192 },
        }),
      });
      const gd = await gr.json();
      if (!gr.ok) return res.status(502).json({ error: gd?.error?.message || "upstream error" });
      const gtext = (gd.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
      if (!gtext) return res.status(502).json({ error: "empty reply" });
      return res.json({ text: gtext });
    }

    // images belong to the last user message only
    const imgs = Array.isArray(req.body?.images)
      ? req.body.images
          .slice(0, 5)
          .filter((i) => /^image\/(jpeg|png|gif|webp)$/.test(i?.media_type) && typeof i?.data === "string")
      : [];
    if (imgs.length) {
      const last = messages[messages.length - 1];
      last.content = [
        ...imgs.map((i) => ({ type: "image", source: { type: "base64", media_type: i.media_type, data: i.data } })),
        { type: "text", text: last.content },
      ];
    }

    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": API_KEY,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: MODEL, max_tokens: 8000, system: SYSTEM, messages }),
    });

    const data = await r.json();
    if (!r.ok) return res.status(502).json({ error: data?.error?.message || "upstream error" });

    const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
    res.json({ text });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
});

// the chat page: your Render link opens it in any browser
const FILES = {
  "/": "index.html",
  "/index.html": "index.html",
  "/manifest.webmanifest": "manifest.webmanifest",
  "/sw.js": "sw.js",
  "/icon-192.png": "icon-192.png",
  "/icon-512.png": "icon-512.png",
};
for (const [url, file] of Object.entries(FILES)) {
  app.get(url, (_req, res) => res.sendFile(path.join(__dirname, file)));
}

app.listen(PORT, () => console.log(`mostai on :${PORT}`));
