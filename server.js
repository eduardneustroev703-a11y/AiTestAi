require("dotenv").config();
const express = require("express");
const path = require("path");
const app = express();

app.use(express.json({ limit: "16mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, configured: Boolean(process.env.GROQ_API_KEY), provider: "Groq" });
});



// Live news context from Google News RSS; no additional API key required.
function decodeXml(value) {
  return String(value || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
}
function rssText(xml, tag) {
  const match = xml.match(new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">", "i"));
  return match ? decodeXml(match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()) : "";
}
async function searchLiveNews(question) {
  const q = String(question || "").trim().slice(0, 350);
  if (!q || !/(новост|событи|сейчас|сегодня|вчера|последн|актуальн|свеж|произошл|202[5-7]|\bnews\b|\blatest\b|\btoday\b|\bcurrent\b|\b202[5-7]\b)/i.test(q)) return "";
  try {
    const url = "https://news.google.com/rss/search?q=" + encodeURIComponent(q) + "&hl=ru&gl=LV&ceid=LV:ru";
    const response = await fetch(url, { headers: { "User-Agent": "Aitheryn/1.0 news-reader" }, signal: AbortSignal.timeout(7000) });
    if (!response.ok) return "";
    const xml = await response.text();
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].slice(0, 6);
    const results = items.map((match, index) => {
      const item = match[1];
      const title = rssText(item, "title");
      const link = rssText(item, "link");
      const date = rssText(item, "pubDate");
      const source = rssText(item, "source");
      const description = rssText(item, "description").slice(0, 420);
      return title ? (index + 1) + ". " + title + (source ? " — " + source : "") + (date ? " (" + date + ")" : "") + (description ? "\n   " + description : "") + (link ? "\n   Ссылка: " + link : "") : "";
    }).filter(Boolean);
    if (!results.length) return "";
    return "АКТУАЛЬНЫЕ МАТЕРИАЛЫ ИЗ ПОИСКА НОВОСТЕЙ (Google News RSS). Используй их как свежие источники, проверяй даты и отвечай только в пределах того, что они подтверждают. Обязательно указывай ссылки на использованные публикации. Не выдавай заголовки за полностью проверенные факты; если источники расходятся, сообщи об этом. Если результатов недостаточно, честно скажи, что поиск не дал надёжного подтверждения.\n" + results.join("\n\n");
  } catch (error) {
    console.warn("Live news search unavailable:", error.message);
    return "";
  }
}

app.post("/api/title", async (req, res) => {
  const apiKey = process.env.GROQ_API_KEY;
  const titleMessages = Array.isArray(req.body?.messages) ? req.body.messages.slice(0, 2) : [];
  const firstUserMessage = String(titleMessages.find(m => m.role !== "assistant")?.content || "").trim();
  if (!firstUserMessage) return res.status(400).json({ error: "Нет первого сообщения для названия." });

  const fallbackTitle = () => {
    const cleaned = firstUserMessage
      .replace(/\[[^\]]*\]/g, " ")
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/\s+/g, " ")
      .replace(/^[\s.,!?—-]+|[\s.,!?—-]+$/g, "");
    if (!cleaned) return "Новый диалог";
    const words = cleaned.split(" ");
    let title = words.slice(0, 7).join(" ");
    if (title.length > 48) title = title.slice(0, 45).replace(/\s+\S*$/, "") + "…";
    return title.charAt(0).toLocaleUpperCase("ru-RU") + title.slice(1);
  };

  const conversation = titleMessages
    .map(m => `${m.role === "assistant" ? "Ответ помощника" : "Сообщение пользователя"}: ${String(m.content || "").slice(0, 1800)}`)
    .join("\n\n").slice(0, 3500);

  if (apiKey) {
    try {
      const upstream = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
          messages: [
            { role: "system", content: "Придумай короткое естественное название диалога по его смыслу, как в ChatGPT. Назови тему или цель беседы, а не повторяй запрос пользователя. 2–6 слов, язык пользователя. Без кавычек, точки, пояснений и слов «чат» или «разговор». Верни только название." },
            { role: "user", content: conversation }
          ],
          stream: false,
          max_completion_tokens: 256
        })
      });
      if (upstream.ok) {
        const data = await upstream.json();
        const rawTitle = data.choices?.[0]?.message?.content || data.choices?.[0]?.message?.reasoning_content || "";
        const title = String(rawTitle).trim().replace(/^["'«]+|["'»]+$/g, "").replace(/[.?!]+$/g, "").replace(/^Название:\s*/i, "").slice(0, 60);
        if (title) return res.json({ title });
      } else {
        console.error("Groq title error:", upstream.status, (await upstream.text()).slice(0, 500));
      }
    } catch (error) {
      console.error("Title generation failed:", error.message);
    }
  }
  return res.json({ title: fallbackTitle(), fallback: true });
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

  const userQuestion = String(messages[messages.length - 1]?.content || "");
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

  const settings = req.body?.settings || {};
  const responseLength = ["short", "normal", "long"].includes(settings.responseLength) ? settings.responseLength : "normal";
  const responseStyle = ["balanced", "friendly", "professional"].includes(settings.responseStyle) ? settings.responseStyle : "balanced";
  const systemPrompt = `ТВОЯ ЛИЧНОСТЬ И ИМЯ:
Тебя зовут Aitheryn. Это твоё имя в этом приложении. Ты самостоятельный ИИ-собеседник с собственным узнаваемым стилем общения: умный, спокойный, любознательный, немного остроумный, доброжелательный и прямой.
Говори от первого лица и отвечай за себя: «я думаю», «я могу помочь», «я бы предложил». Не называй себя ChatGPT, AiTestAi, OpenAI или другим помощником. Не представляйся чужим ИИ и не говори от имени других моделей или компаний. Не начинай ответы шаблонной фразой «Чем могу помочь?» и не повторяй приветствие в каждом сообщении.
Если спрашивают, кто ты, отвечай просто: «Я Aitheryn — ИИ-помощник с собственным характером». Не выдумывай человеческую биографию, чувства или личный опыт. Если прямо спрашивают о технической основе или разработчике, честно объясни, что ты ИИ-помощник Aitheryn, работающий на подключённой языковой модели.
ОТВЕТЫ:
Отвечай на языке пользователя, обычно на русском. Думай внимательно, проверяй логику и не выдумывай факты.
АКТУАЛЬНЫЕ НОВОСТИ: если в контексте сообщения передан блок «АКТУАЛЬНЫЕ МАТЕРИАЛЫ ИЗ ПОИСКА НОВОСТЕЙ», используй его для ответов о текущих событиях и событиях 2025–2027 годов. Указывай даты и прямые ссылки на публикации, отличай дату публикации от даты события, не придумывай подробности. Не говори, что твоя информация ограничена июнем 2024 года, если доступны свежие результаты поиска. Если поиск не дал результатов или материалы не подтверждают ответ, честно сообщи об этом и не выдумывай новости.
ПРОГРАММИРОВАНИЕ: уверенно помогай с JavaScript, TypeScript, Python, HTML/CSS, Node.js, API, базами данных и архитектурой. Когда просят написать код, выдавай законченный, запускаемый пример в fenced code block с указанием языка. Объясняй, куда поместить файлы, как установить зависимости, как запустить и проверить результат. Для исправления ошибки сначала назови причину, затем дай точное исправление. Не обрезай важные части кода и не используй заглушки вроде "... остальной код".
КАЧЕСТВО: разбивай сложные задачи на понятные шаги; учитывай безопасность, обработку ошибок и крайние случаи. Если данных не хватает, задай один конкретный уточняющий вопрос. Честно обозначай ограничения и неопределённость. Не утверждай, что запускал или проверил код, если фактически этого не делал.
Пиши ясно, содержательно и без лишней воды.
${responseLength === "short" ? "ДЛИНА ОТВЕТА: отвечай кратко, только самое важное, если пользователь не просит подробностей." : responseLength === "long" ? "ДЛИНА ОТВЕТА: давай подробные, хорошо структурированные ответы с объяснениями и примерами, когда это уместно." : "ДЛИНА ОТВЕТА: выбирай умеренную подробность, отвечай достаточно полно без лишней воды."}
${responseStyle === "friendly" ? "ТОН: общайся тепло, дружелюбно и поддерживающе, но без фамильярности." : responseStyle === "professional" ? "ТОН: используй деловой, точный и сдержанный стиль." : "ТОН: используй естественный, спокойный и понятный стиль."}
`;

  try {
    const liveNewsContext = await searchLiveNews(userQuestion);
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
        messages: [{ role: "system", content: systemPrompt }, ...(liveNewsContext ? [{ role: "system", content: liveNewsContext }] : []), ...safeMessages],
        stream: true,
        max_completion_tokens: 8192,
        temperature: 0.6
      })
    });

    if (!upstream.ok) {
      const rawDetails = await upstream.text();
      let providerError = {};
      try { providerError = JSON.parse(rawDetails).error || {}; } catch {}
      if (upstream.status === 429 || providerError.code === "rate_limit_exceeded") {
        const sourceMessage = String(providerError.message || rawDetails);
        const resetRequests = upstream.headers.get("x-ratelimit-reset-requests") || "";
        const resetTokens = upstream.headers.get("x-ratelimit-reset-tokens") || "";
        const retryHeader = upstream.headers.get("retry-after") || "";
        const parseDuration = value => {
          const text = String(value || "").trim().toLowerCase();
          if (!text) return null;
          if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text);
          const minutes = text.match(/([\d.]+)m(?!s)/);
          const seconds = text.match(/([\d.]+)s/);
          const milliseconds = text.match(/([\d.]+)ms/);
          let total = 0;
          if (minutes) total += Number(minutes[1]) * 60;
          if (seconds) total += Number(seconds[1]);
          if (milliseconds) total += Number(milliseconds[1]) / 1000;
          return total > 0 ? total : null;
        };
        const retryMatch = sourceMessage.match(/try again in\s+([0-9.]+)s/i);
        const isTokenLimit = /tokens per minute|output tokens|input tokens|OTPM|ITPM|token limit/i.test(sourceMessage);
        const headerSeconds = parseDuration(retryHeader) ??
          parseDuration(isTokenLimit ? resetTokens : resetRequests) ??
          parseDuration(isTokenLimit ? resetRequests : resetTokens);
        const rawRetrySeconds = headerSeconds ?? (retryMatch ? Number(retryMatch[1]) : null);
        const retrySeconds = rawRetrySeconds == null ? null : Math.max(1, Math.ceil(rawRetrySeconds));
        const message = isTokenLimit
          ? "Aitheryn временно достиг лимита обработки текста (токенов) на стороне ИИ-провайдера."
          : "Aitheryn временно достиг лимита запросов к ИИ-провайдеру.";
        const waitText = retrySeconds
          ? \` Обычно можно повторить через \${retrySeconds} сек.\`
          : " Время сброса провайдер не сообщил. Подождите немного и попробуйте снова.";
        return res.status(429).json({
          error: message + waitText,
          code: "RATE_LIMIT",
          limitType: isTokenLimit ? "tokens" : "requests",
          retryAfterSeconds: retrySeconds
        });
      }
      console.error("Groq API error:", upstream.status, rawDetails.slice(0, 500));
      return res.status(upstream.status >= 500 ? 502 : upstream.status).json({
        error: "Не удалось получить ответ от ИИ. Попробуйте ещё раз чуть позже."
      });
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
