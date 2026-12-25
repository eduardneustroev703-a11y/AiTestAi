require("dotenv").config();
const express = require("express");
const path = require("path");
const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.get("/api/health", (_req, res) => res.json({ ok: true, configured: Boolean(process.env.OPENAI_API_KEY) }));
app.post("/api/chat", async (req, res) => {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return res.status(503).json({ error: "ИИ пока не подключён. Добавьте OPENAI_API_KEY в переменные окружения." });
  const messages = req.body && req.body.messages;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 80) return res.status(400).json({ error: "Некорректная история чата." });
  const safeMessages = messages.map(m => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content || "").slice(0, 20000) })).filter(m => m.content.trim());
  if (!safeMessages.length || safeMessages[safeMessages.length - 1].role !== "user") return res.status(400).json({ error: "Последнее сообщение должно быть от пользователя." });
  try {
    const upstream = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: process.env.OPENAI_MODEL || "gpt-4.1-mini", messages: [{ role: "system", content: "You are AiTestAi, a helpful, thoughtful assistant. Reply in the user's language. Use clear structure and concise explanations. If you are unsure, say so." }, ...safeMessages], stream: true, temperature: 0.7 })
    });
    if (!upstream.ok) return res.status(upstream.status).json({ error: `Ошибка API (${upstream.status}): ${(await upstream.text()).slice(0, 500)}` });
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8"); res.setHeader("Cache-Control", "no-cache, no-transform"); res.setHeader("Connection", "keep-alive"); res.flushHeaders?.();
    const reader = upstream.body.getReader(), decoder = new TextDecoder(); let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read(); if (done) break;
        buffer += decoder.decode(value, { stream: true }); const lines = buffer.split("\n"); buffer = lines.pop() || "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue; const data = line.slice(5).trim();
          if (data === "[DONE]") { res.write("data: [DONE]\n\n"); continue; }
          try { const parsed = JSON.parse(data), content = parsed.choices?.[0]?.delta?.content; if (content) res.write(`data: ${JSON.stringify({ text: content })}\n\n`); } catch {}
        }
      }
      res.write("data: [DONE]\n\n");
    } catch { if (!res.destroyed) res.write(`data: ${JSON.stringify({ error: "Поток ответа прерван." })}\n\n`); }
    finally { if (!res.writableEnded) res.end(); }
  } catch { if (!res.headersSent) res.status(500).json({ error: "Не удалось связаться с ИИ-сервисом. Проверьте подключение и API-ключ." }); else if (!res.destroyed) res.end(); }
});
app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`AiTestAi запущен на порту ${port}`));