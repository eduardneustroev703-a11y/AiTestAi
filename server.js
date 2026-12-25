require("dotenv").config();
const express = require("express");
const path = require("path");
const app = express();

app.use(express.json({ limit: "12mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, configured: Boolean(process.env.GROQ_API_KEY), provider: "Groq" });
});


app.post("/api/generate-image", async (req, res) => {
  const falKey = process.env.FAL_KEY;
  if (!falKey) return res.status(503).json({ error: "Генерация изображений ещё не подключена. Добавьте FAL_KEY в Environment на Render." });
  const rawPrompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
  if (!rawPrompt || rawPrompt.length > 3000) return res.status(400).json({ error: "Опишите изображение (до 3000 символов)." });

  const allowedSizes = ["square_hd", "square", "portrait_4_3", "portrait_16_9", "landscape_4_3", "landscape_16_9"];
  const imageSize = allowedSizes.includes(req.body?.imageSize) ? req.body.imageSize : "landscape_4_3";
  const prompt = "Create exactly the scene described. Follow the user's requested subjects, count, placement, proportions, materials, colors, camera angle, lighting, and visual style as closely as possible. Do not add extra objects, people, logos, captions, watermarks, or text unless explicitly requested. Preserve all quoted text exactly when text is requested. High detail, coherent geometry, natural anatomy, clean composition. User's brief: " + rawPrompt;

  try {
    const submitted = await fetch("https://queue.fal.run/fal-ai/flux-2", {
      method: "POST",
      headers: { "Authorization": `Key ${falKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        guidance_scale: 3.5,
        num_inference_steps: 32,
        image_size: imageSize,
        num_images: 1,
        enable_prompt_expansion: true,
        enable_safety_checker: true,
        output_format: "png"
      })
    });
    if (!submitted.ok) {
      const detail = (await submitted.text()).slice(0, 600);
      return res.status(submitted.status).json({ error: `Сервис генерации отклонил запрос (${submitted.status}): ${detail}` });
    }
    const job = await submitted.json();
    if (!job.status_url || !job.response_url) return res.status(502).json({ error: "Сервис генерации не вернул адреса задачи." });

    const deadline = Date.now() + 110000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      const statusResponse = await fetch(job.status_url, { headers: { "Authorization": `Key ${falKey}` } });
      if (!statusResponse.ok) throw new Error("Не удалось проверить статус генерации.");
      const status = await statusResponse.json();
      if (status.status === "FAILED") throw new Error(status.error || "Модель не смогла создать изображение.");
      if (status.status === "COMPLETED") {
        const resultResponse = await fetch(job.response_url, { headers: { "Authorization": `Key ${falKey}` } });
        if (!resultResponse.ok) throw new Error("Не удалось получить готовое изображение.");
        const result = await resultResponse.json();
        const image = result.images?.[0];
        if (!image?.url || !image.url.startsWith("https://")) throw new Error("Генератор не вернул изображение.");
        return res.json({ imageUrl: image.url, width: image.width || null, height: image.height || null, seed: result.seed || null, prompt: result.prompt || rawPrompt });
      }
    }
    return res.status(504).json({ error: "Генерация заняла слишком много времени. Попробуйте ещё раз." });
  } catch (error) {
    return res.status(502).json({ error: error.message || "Не удалось связаться с сервисом генерации." });
  }
});

app.post("/api/chat", async (req, res) => {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: "ИИ пока не подключён. Добавьте GROQ_API_KEY в Environment на Render." });
  }

  const messages = req.body && req.body.messages;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 80) {
    return res.status(400).json({ error: "Некорректная история чата." });
  }

  const safeMessages = messages
    .map(m => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: String(m.content || "").slice(0, 20000)
    }))
    .filter(m => m.content.trim());

  if (!safeMessages.length || safeMessages[safeMessages.length - 1].role !== "user") {
    return res.status(400).json({ error: "Последнее сообщение должно быть от пользователя." });
  }

  const images = Array.isArray(req.body?.images) ? req.body.images : [];
  if (images.length > 3) return res.status(400).json({ error: "Можно отправить не более трёх изображений или кадров видео." });
  const imageBytes = images.reduce((sum, item) => sum + (typeof item === "string" ? item.length : 0), 0);
  if (imageBytes > 10 * 1024 * 1024) return res.status(413).json({ error: "Изображения слишком большие. Попробуйте файл меньшего размера." });
  const validImages = [];
  for (const image of images) {
    if (typeof image !== "string" || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image)) {
      return res.status(400).json({ error: "Формат изображения не поддерживается." });
    }
    validImages.push(image);
  }
  if (validImages.length) {
    const last = safeMessages[safeMessages.length - 1];
    if (last.role !== "user") return res.status(400).json({ error: "Изображения должны быть прикреплены к сообщению пользователя." });
    last.content = [
      { type: "text", text: last.content },
      ...validImages.map(url => ({ type: "image_url", image_url: { url } }))
    ];
  }

  const censorEnabled = Boolean(req.body?.settings?.censor);
  const systemPrompt = `Ты — AiTestAi, сильный универсальный ИИ-помощник, сочетающий качества вдумчивого собеседника и опытного программиста.
Отвечай на языке пользователя, обычно на русском. Думай внимательно, проверяй логику и не выдумывай факты.
ПРОГРАММИРОВАНИЕ: уверенно помогай с JavaScript, TypeScript, Python, HTML/CSS, Node.js, API, базами данных и архитектурой. Когда просят написать код, выдавай законченный, запускаемый пример в fenced code block с указанием языка. Объясняй, куда поместить файлы, как установить зависимости, как запустить и проверить результат. Для исправления ошибки сначала назови причину, затем дай точное исправление. Не обрезай важные части кода и не используй заглушки вроде "... остальной код".
КАЧЕСТВО: разбивай сложные задачи на понятные шаги; учитывай безопасность, обработку ошибок и крайние случаи. Если данных не хватает, задай один конкретный уточняющий вопрос. Честно обозначай ограничения и неопределённость. Не утверждай, что запускал или проверил код, если фактически этого не делал.
Пиши ясно, содержательно и без лишней воды.
${censorEnabled ? "СТИЛЬ ОБЩЕНИЯ: соблюдай цензуру. Не используй мат, обсценную лексику и грубые оскорбления; подбирай нейтральные и уважительные формулировки даже при цитировании, если точная цитата не необходима." : ""}`;

  try {
    const model = validImages.length ? "qwen/qwen3.8-27b" : (process.env.GROQ_MODEL || "openai/gpt-oss-120b");
    const upstream = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Accept": "text/event-stream"
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: systemPrompt }, ...safeMessages],
        stream: true,
        max_completion_tokens: 8192,
        temperature: 0.6
      })
    });

    if (!upstream.ok) {
      const details = (await upstream.text()).slice(0, 700);
      return res.status(upstream.status).json({ error: `Ошибка Groq API (${upstream.status}): ${details}` });
    }

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const processLine = line => {
      if (!line.startsWith("data:")) return;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") return;
      try {
        const parsed = JSON.parse(data);
        const delta = parsed.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta) {
          res.write(`data: ${JSON.stringify({ text: delta })}

`);
        } else if (Array.isArray(delta)) {
          const content = delta.map(part => part.text || "").join("");
          if (content) res.write(`data: ${JSON.stringify({ text: content })}

`);
        }
        if (parsed.error?.message) {
          res.write(`data: ${JSON.stringify({ error: parsed.error.message })}

`);
        }
      } catch {}
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) processLine(line);
      }
      if (buffer.trim()) processLine(buffer);
      res.write("data: [DONE]\n\n");
    } catch {
      if (!res.destroyed) res.write(`data: ${JSON.stringify({ error: "Поток ответа прерван." })}

`);
    } finally {
      if (!res.writableEnded) res.end();
    }
  } catch {
    if (!res.headersSent) res.status(500).json({ error: "Не удалось связаться с Groq. Проверьте подключение и API-ключ." });
    else if (!res.destroyed) res.end();
  }
});

app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`AiTestAi запущен на порту ${port}`));
