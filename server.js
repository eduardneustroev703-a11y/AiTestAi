require("dotenv").config();
const express = require("express");
const path = require("path");
const app = express();

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, configured: Boolean(process.env.GEMINI_API_KEY), provider: "Google Gemini" });
});

app.post("/api/chat", async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: "ИИ пока не подключён. Добавьте GEMINI_API_KEY в Environment на Render." });
  }

  const messages = req.body && req.body.messages;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 80) {
    return res.status(400).json({ error: "Некорректная история чата." });
  }

  const safeMessages = messages
    .map(m => ({
      role: m.role === "assistant" ? "model" : "user",
      content: String(m.content || "").slice(0, 20000)
    }))
    .filter(m => m.content.trim());

  if (!safeMessages.length || safeMessages[safeMessages.length - 1].role !== "user") {
    return res.status(400).json({ error: "Последнее сообщение должно быть от пользователя." });
  }

  const systemPrompt = `Ты — AiTestAi, сильный универсальный ИИ-помощник, сочетающий качества вдумчивого собеседника и опытного программиста.
Отвечай на языке пользователя, обычно на русском. Думай внимательно, проверяй логику и не выдумывай факты.
ПРОГРАММИРОВАНИЕ: уверенно помогай с JavaScript, TypeScript, Python, HTML/CSS, Node.js, API, базами данных и архитектурой. Когда просят написать код, выдавай законченный, запускаемый пример в fenced code block с указанием языка. Объясняй, куда поместить файлы, как установить зависимости, как запустить и проверить результат. Для исправления ошибки сначала назови причину, затем дай точное исправление. Не обрезай важные части кода и не используй заглушки вроде "... остальной код".
КАЧЕСТВО: разбивай сложные задачи на понятные шаги; учитывай безопасность, обработку ошибок и крайние случаи. Если данных не хватает, задай один конкретный уточняющий вопрос. Честно обозначай ограничения и неопределённость. Не утверждай, что запускал или проверил код, если фактически этого не делал.
Пиши ясно, содержательно и без лишней воды.`;

  try {
    const model = process.env.GEMINI_MODEL || "gemini-3.8-flash";
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    const upstream = await fetch(endpoint, {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "Content-Type": "application/json",
        "Accept": "text/event-stream"
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: safeMessages.map(m => ({ role: m.role, parts: [{ text: m.content }] })),
        generationConfig: { temperature: 0.6, maxOutputTokens: 8192 }
      })
    });

    if (!upstream.ok) {
      const details = (await upstream.text()).slice(0, 700);
      return res.status(upstream.status).json({ error: `Ошибка Google Gemini API (${upstream.status}): ${details}` });
    }

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          try {
            const parsed = JSON.parse(data);
            const parts = parsed.candidates?.[0]?.content?.parts || [];
            const content = parts.map(part => typeof part.text === "string" ? part.text : "").join("");
            if (content) res.write(`data: ${JSON.stringify({ text: content })}\n\n`);
            const upstreamError = parsed.error?.message;
            if (upstreamError) res.write(`data: ${JSON.stringify({ error: upstreamError })}\n\n`);
          } catch {}
        }
      }
      if (buffer.startsWith("data:")) {
        try {
          const parsed = JSON.parse(buffer.slice(5).trim());
          const content = (parsed.candidates?.[0]?.content?.parts || [])
            .map(part => typeof part.text === "string" ? part.text : "").join("");
          if (content) res.write(`data: ${JSON.stringify({ text: content })}\n\n`);
        } catch {}
      }
      res.write("data: [DONE]\n\n");
    } catch {
      if (!res.destroyed) res.write(`data: ${JSON.stringify({ error: "Поток ответа прерван." })}\n\n`);
    } finally {
      if (!res.writableEnded) res.end();
    }
  } catch {
    if (!res.headersSent) res.status(500).json({ error: "Не удалось связаться с Google Gemini. Проверьте подключение и API-ключ." });
    else if (!res.destroyed) res.end();
  }
});

app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`AiTestAi запущен на порту ${port}`));
