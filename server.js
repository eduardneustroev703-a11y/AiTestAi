require("dotenv").config();
const express = require("express");
const path = require("path");
const app = express();

app.use(express.json({ limit: "16mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, configured: Boolean(process.env.GROQ_API_KEY), provider: "Groq" });
});


function getFalKey() {
  // Render env values can accidentally contain copied line breaks or spaces.
  return String(process.env.FAL_KEY || "").replace(/[\s\r\n]+/g, "");
}

function falErrorMessage(error) {
  const candidates = [
    error?.body?.detail,
    error?.body?.message,
    error?.response?.data?.detail,
    error?.response?.data?.message,
    error?.message,
    error?.toString?.()
  ];
  const message = candidates.find(value => typeof value === "string" && value.trim());
  return message ? message.slice(0, 900) : "fal.ai не вернул подробности ошибки. Проверьте Render Logs.";
}

async function runFalImage(endpoint, input) {
  const { fal } = await import("@fal-ai/client");
  fal.config({ credentials: getFalKey() });
  const result = await fal.subscribe(endpoint, { input });
  return result.data || result;
}

function detailedImagePrompt(rawPrompt) {
  return [
    "Follow the user's brief with high visual fidelity.",
    "Prioritize the exact requested subject count, identity, pose, spatial relationships, proportions, camera angle, perspective, materials, color palette, lighting, and background.",
    "Do not invent extra subjects, props, logos, labels, borders, captions, or watermarks.",
    "If the user requests text in the image, reproduce the requested wording, spelling, capitalization, and placement exactly; do not add other text.",
    "Keep the composition coherent and all important requested details visible.",
    "User's exact brief: " + rawPrompt
  ].join("\n\n");
}

const imageRatios = new Set(["auto","21:9","16:9","3:2","4:3","5:4","1:1","4:5","3:4","2:3","9:16"]);
function validateImageInputs(images) {
  if (!Array.isArray(images) || images.length < 1 || images.length > 3) throw new Error("Прикрепите от 1 до 3 фотографий.");
  const accepted = [];
  let total = 0;
  for (const value of images) {
    if (typeof value !== "string") throw new Error("Некорректное изображение.");
    const match = value.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw new Error("Поддерживаются только JPG, PNG и WebP.");
    const bytes = Buffer.from(match[2], "base64");
    total += bytes.length;
    if (bytes.length > 8 * 1024 * 1024 || total > 10 * 1024 * 1024) throw new Error("Размер фотографий слишком большой (максимум 10 МБ суммарно).");
    accepted.push({ bytes, mime: match[1] });
  }
  return accepted;
}

app.post("/api/generate-image", async (req, res) => {
  if (!getFalKey()) return res.status(503).json({ error: "Добавьте FAL_KEY в Environment на Render." });
  const rawPrompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
  if (rawPrompt.length < 3 || rawPrompt.length > 3000) return res.status(400).json({ error: "Опишите изображение (от 3 до 3000 символов)." });
  const aspectRatio = imageRatios.has(req.body?.aspectRatio) ? req.body.aspectRatio : "4:3";
  try {
    const data = await runFalImage("google/nano-banana-3", {
      prompt: detailedImagePrompt(rawPrompt),
      num_images: 1,
      aspect_ratio: aspectRatio,
      output_format: "png",
      resolution: "2K",
      thinking_level: "high",
      safety_tolerance: "4"
    });
    const image = data.images?.[0];
    if (!image?.url || !image.url.startsWith("https://")) throw new Error("Генератор не вернул готовое изображение.");
    res.json({ imageUrl: image.url, width: image.width || null, height: image.height || null, seed: data.seed || null, prompt: data.prompt || rawPrompt });
  } catch (error) {
    console.error("Image generation failed:", { message: falErrorMessage(error), status: error?.status || error?.statusCode || null, body: error?.body || null });
    res.status(502).json({ error: falErrorMessage(error) });
  }
});

app.post("/api/edit-image", async (req, res) => {
  if (!process.env.FAL_KEY) return res.status(503).json({ error: "Добавьте FAL_KEY в Environment на Render." });
  const rawPrompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
  if (rawPrompt.length < 3 || rawPrompt.length > 3000) return res.status(400).json({ error: "Опишите, что нужно изменить (от 3 до 3000 символов)." });
  try {
    const sources = validateImageInputs(req.body?.images);
    const { fal } = await import("@fal-ai/client");
    fal.config({ credentials: getFalKey() });
    const imageUrls = await Promise.all(sources.map(async (source, index) => {
      const blob = new Blob([source.bytes], { type: source.mime });
      Object.defineProperty(blob, "name", { value: `reference-${index + 1}.${source.mime === "image/png" ? "png" : source.mime === "image/webp" ? "webp" : "jpg"}` });
      return fal.storage.upload(blob);
    }));
    const ratio = imageRatios.has(req.body?.aspectRatio) ? req.body.aspectRatio : "auto";
    const data = await runFalImage("google/nano-banana-3/edit", {
      prompt: "Edit the supplied reference image(s) according to this exact instruction. Preserve all parts not mentioned by the user, including identity, framing, composition, and important details. Do not add unrelated elements. User instruction: " + rawPrompt,
      image_urls: imageUrls,
      num_images: 1,
      aspect_ratio: ratio,
      output_format: "png",
      resolution: "2K",
      thinking_level: "high",
      safety_tolerance: "4"
    });
    const image = data.images?.[0];
    if (!image?.url || !image.url.startsWith("https://")) throw new Error("Модель редактирования не вернула готовое изображение.");
    res.json({ imageUrl: image.url, width: image.width || null, height: image.height || null, prompt: data.prompt || rawPrompt });
  } catch (error) {
    console.error("Image editing failed:", { message: falErrorMessage(error), status: error?.status || error?.statusCode || null, body: error?.body || null });
    res.status(502).json({ error: falErrorMessage(error) });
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
