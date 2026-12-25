(() => {
"use strict";
const $ = (s) => document.querySelector(s);
const KEY = "aitestai_chats_v1", PREFS = "aitestai_prefs_v1";
let chats = [];
try { chats = JSON.parse(localStorage.getItem(KEY) || "[]"); if (!Array.isArray(chats)) chats = []; } catch {}
let prefs = { theme: "light", censor: false };
try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem(PREFS) || "{}") }; } catch {}
let current = null, busy = false, aborter = null, attached = null, streamFrame = 0, imageMode = false;
const messages = $("#messages"), welcome = $("#welcome"), input = $("#prompt"), send = $("#send");
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(chats)); } catch { toast("Не удалось сохранить историю: заполнено хранилище браузера."); } };
function savePrefs() { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch {} applyTheme(); }
function applyTheme() {
  let theme = prefs.theme;
  if (theme === "system") theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  $("#themeSelect").value = prefs.theme;
  $("#censorToggle").checked = !!prefs.censor;
}
function chat() { return chats.find(c => c.id === current); }
function esc(value) { return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function format(value) {
  let out = esc(value);
  out = out.replace(/```([\w+-]*)\n?([\s\S]*?)```/g, (_, lang, code) =>
    '<div class="code-wrap"><div class="code-head"><span>' + esc(lang || "code") +
    '</span><button type="button" class="copy-code">Копировать</button></div><pre><code>' +
    code.replace(/\n$/, "") + '</code></pre></div>');
  out = out.replace(/`([^`\n]+)`/g, '<code class="inline-code">$1</code>');
  out = out.replace(/\*\*(.*?)\*\*/g, "<b>$1</b>").replace(/\n/g, "<br>");
  return out;
}
let toastTimer;
function toast(message) {
  const el = $("#toast"); el.textContent = message; el.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
}
function drawHistory() {
  const el = $("#history"), fragment = document.createDocumentFragment();
  [...chats].sort((a,b) => b.updated-a.updated).forEach(c => {
    const b = document.createElement("button"); b.type = "button";
    b.textContent = c.title || "Новый чат"; b.className = c.id === current ? "active" : "";
    b.dataset.chatId = c.id; fragment.append(b);
  });
  el.replaceChildren(fragment);
}
function render() {
  const c = chat(); messages.replaceChildren();
  welcome.style.display = c && c.messages.length ? "none" : "block";
  if (c) c.messages.forEach(m => { const bubble = appendMessage(m.role, m.content); if (m.imageUrl) addGeneratedImage(bubble, m.imageUrl); });
  drawHistory();
  requestAnimationFrame(() => { const area = $("#conversation"); area.scrollTop = area.scrollHeight; });
}
function appendMessage(role, content) {
  const row = document.createElement("div"); row.className = "message " + role;
  const bubble = document.createElement("div"); bubble.className = "bubble";
  bubble.innerHTML = role === "user" ? esc(content) : format(content);
  row.append(bubble); messages.append(row); return bubble;
}
function closeSidebar() { $("#sidebar").classList.remove("open"); }
function fresh() {
  if (busy && aborter) aborter.abort();
  current = null; render(); input.focus(); closeSidebar();
}
function setAttachment(file) {
  const el = $("#attachment");
  if (!file) { el.hidden = true; el.replaceChildren(); return; }
  el.hidden = false;
  const name = document.createElement("span"); name.textContent = "📎 " + file.name;
  const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "×"; remove.setAttribute("aria-label","Удалить файл");
  remove.addEventListener("click", () => { attached = null; $("#file").value = ""; setAttachment(null); });
  const children = [];
  if (Array.isArray(file.images) && file.images.length) {
    const previews = document.createElement("div"); previews.className = "attachment-previews";
    file.images.forEach((url, index) => { const img = document.createElement("img"); img.src = url; img.alt = "Предпросмотр изображения " + (index + 1); previews.append(img); });
    children.push(previews);
  }
  children.push(name, remove); el.replaceChildren(...children);
}
async function imageToDataUrl(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return canvas.toDataURL("image/jpeg", 0.78);
}
async function extractVideoFrames(file) {
  const url = URL.createObjectURL(file), video = document.createElement("video");
  video.preload = "metadata"; video.muted = true; video.playsInline = true; video.src = url;
  try {
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve; video.onerror = () => reject(new Error("Браузер не смог открыть это видео."));
      setTimeout(() => reject(new Error("Видео слишком долго открывается.")), 15000);
    });
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    if (!duration) throw new Error("Не удалось определить длительность видео.");
    const times = [...new Set([Math.min(.1,duration/2), duration*.5, Math.max(0,duration-.15)])];
    const frames = [];
    for (const time of times) {
      await new Promise((resolve, reject) => {
        const done = () => { video.removeEventListener("seeked", done); resolve(); };
        video.addEventListener("seeked", done, { once:true });
        video.currentTime = time;
        setTimeout(() => reject(new Error("Не удалось прочитать кадр видео.")), 10000);
      });
      const scale = Math.min(1, 1024 / Math.max(video.videoWidth, video.videoHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push(canvas.toDataURL("image/jpeg", .72));
    }
    return frames;
  } finally { URL.revokeObjectURL(url); video.removeAttribute("src"); video.load(); }
}
$("#file").addEventListener("change", async e => {
  const files = Array.from(e.target.files || []); if (!files.length) return;
  const allImages = files.every(file => file.type.startsWith("image/"));
  try {
    if (allImages) {
      if (files.length > 3) throw new Error("Можно прикрепить до трёх фотографий за раз.");
      if (files.some(file => file.size > 15 * 1024 * 1024)) throw new Error("Каждое фото должно быть меньше 15 МБ.");
      const images = await Promise.all(files.map(imageToDataUrl));
      attached = { name: files.map(file => file.name).join(", "), images };
    } else {
      if (files.length > 1) throw new Error("Для видео или документов прикрепляйте по одному файлу. Несколько фото можно отправить вместе.");
      const file = files[0];
      if (file.type.startsWith("video/")) {
        if (file.size > 30 * 1024 * 1024) throw new Error("Видео должно быть меньше 30 МБ.");
        toast("Подготавливаю кадры видео…");
        attached = { name:file.name, images:await extractVideoFrames(file) };
      } else {
        if (file.size > 500000) throw new Error("Текстовый файл должен быть меньше 500 КБ.");
        attached = { name:file.name, content:await file.text() };
      }
    }
    setAttachment(attached);
  } catch (error) { attached = null; e.target.value = ""; setAttachment(null); toast(error.message || "Не удалось прочитать файл."); }
});
function addGeneratedImage(bubble, url) {
  const safe = new URL(url);
  if (safe.protocol !== "https:") return;
  const link = document.createElement("a"); link.href = safe.href; link.target = "_blank"; link.rel = "noopener noreferrer";
  const img = document.createElement("img"); img.src = safe.href; img.alt = "Созданное ИИ изображение"; img.loading = "lazy"; img.className = "generated-image";
  link.append(img);
  const download = document.createElement("a"); download.href = safe.href; download.target = "_blank"; download.rel = "noopener noreferrer"; download.textContent = "Открыть / сохранить изображение"; download.className = "image-download";
  bubble.append(document.createElement("br"), link, document.createElement("br"), download);
}
async function generateImage(text) {
  if (busy || !text.trim()) return;
  const prompt = text.trim();
  const sourceImages = attached?.images || [];
  let c = chat();
  if (!c) { c = { id: Date.now().toString(36), title: prompt.slice(0,42), messages: [], updated: Date.now() }; chats.push(c); current = c.id; }
  c.messages.push({ role:"user", content:(sourceImages.length ? "Изменить изображение: " : "Создать изображение: ") + prompt });
  input.value = ""; input.style.height = "auto";
  attached = null; $("#file").value = ""; setAttachment(null);
  busy = true; send.disabled = true; send.textContent = "…"; welcome.style.display = "none";
  appendMessage("user", (sourceImages.length ? "✎ Изменить изображение: " : "✧ Создать изображение: ") + prompt);
  const bubble = appendMessage("assistant", "Готовлю изображение… Это может занять некоторое время.");
  try {
    const response = await fetch(sourceImages.length ? "/api/edit-image" : "/api/generate-image", {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({ prompt, aspectRatio:$("#imageRatio").value, images:sourceImages })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Не удалось создать изображение.");
    bubble.textContent = "Готово! Изображение создано.";
    addGeneratedImage(bubble, data.imageUrl);
    c.messages.push({ role:"assistant", content:"Готово! Изображение создано.", imageUrl:data.imageUrl });
  } catch (error) {
    bubble.textContent = error.message || "Ошибка генерации.";
    c.messages.push({ role:"assistant", content:bubble.textContent });
    toast(bubble.textContent);
  } finally {
    busy = false; send.disabled = false; send.textContent = "↑";
    c.updated = Date.now(); save(); drawHistory(); input.focus();
  }
}
$("#imageModeBtn").addEventListener("click", () => {
  imageMode = !imageMode;
  $("#imageModeBtn").classList.toggle("active", imageMode);
  $("#imageModeBtn").setAttribute("aria-pressed", String(imageMode));
  $("#imageRatio").hidden = !imageMode;
  input.placeholder = imageMode ? "Опишите изображение как можно точнее..." : "Напишите сообщение AiTestAi...";
  if (imageMode) toast("Режим создания изображений включён");
});

async function ask(text) {
  if (busy || (!text.trim() && !attached)) return;
  const userText = text.trim();
  const mediaImages = attached?.images || [];
  let c = chat();
  if (!c) { c = { id: Date.now().toString(36), title: (userText || attached.name).slice(0,42), messages: [], updated: Date.now() }; chats.push(c); current = c.id; }
  let prompt = userText;
  if (attached?.content) prompt += (prompt ? "\n\n" : "") + "[Содержимое файла " + attached.name + "]\n" + attached.content + "\n[Конец файла]";
  else if (attached?.images?.length) prompt += (prompt ? "\n\n" : "") + "[Прикреплён файл: " + attached.name + ". Изучи изображение или кадры видео.]";
  c.messages.push({ role: "user", content: prompt });
  input.value = ""; input.style.height = "auto";
  attached = null; $("#file").value = ""; setAttachment(null);
  busy = true; send.disabled = true; send.textContent = "…";
  welcome.style.display = "none";
  appendMessage("user", prompt);
  const assistantBubble = appendMessage("assistant", "");
  aborter = new AbortController();
  let pending = "", full = "", rafQueued = false;
  const paint = () => {
    rafQueued = false;
    if (pending) { full += pending; pending = ""; assistantBubble.innerHTML = format(full); }
    const area = $("#conversation"); area.scrollTop = area.scrollHeight;
  };
  const schedulePaint = () => { if (!rafQueued) { rafQueued = true; streamFrame = requestAnimationFrame(paint); } };
  try {
    const response = await fetch("/api/chat", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: c.messages, images: mediaImages, settings: { censor: !!prefs.censor } }),
      signal: aborter.signal
    });
    if (!response.ok) {
      let detail = "Ошибка запроса (" + response.status + ")";
      try { const data = await response.json(); detail = data.error || detail; } catch {}
      throw new Error(detail);
    }
    if (!response.body) throw new Error("Браузер не поддерживает потоковый ответ.");
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = "";
    const handleLine = line => {
      if (!line.startsWith("data:")) return;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") return;
      try {
        const event = JSON.parse(data);
        if (event.error) throw new Error(event.error);
        if (typeof event.text === "string") { pending += event.text; schedulePaint(); }
      } catch (error) { if (error instanceof SyntaxError) return; throw error; }
    };
    while (true) {
      const result = await reader.read(); if (result.done) break;
      buffer += decoder.decode(result.value, { stream: true });
      const lines = buffer.split("\n"); buffer = lines.pop() || "";
      for (const line of lines) handleLine(line.replace(/\r$/, ""));
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleLine(buffer.replace(/\r$/, ""));
    if (rafQueued) { cancelAnimationFrame(streamFrame); paint(); }
    else paint();
    if (!full && !pending) full = assistantBubble.textContent || "";
    c.messages.push({ role: "assistant", content: full });
  } catch (error) {
    if (error.name === "AbortError") {
      if (full || pending) { paint(); full += pending; c.messages.push({ role: "assistant", content: full }); }
      else { assistantBubble.remove(); }
    } else {
      paint(); const message = error.message || "Неизвестная ошибка.";
      assistantBubble.textContent = message; toast(message);
      c.messages.push({ role: "assistant", content: message });
    }
  } finally {
    busy = false; aborter = null; send.disabled = false; send.textContent = "↑";
    c.updated = Date.now(); save(); drawHistory(); input.focus();
  }
}
$("#form").addEventListener("submit", e => { e.preventDefault(); if (imageMode) generateImage(input.value); else ask(input.value); });
input.addEventListener("input", () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight,180) + "px"; });
input.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#form").requestSubmit(); } });
$("#new").addEventListener("click", fresh); $("#newtop").addEventListener("click", fresh);
$("#menu").addEventListener("click", () => $("#sidebar").classList.add("open"));
$("#close").addEventListener("click", closeSidebar);
$("#history").addEventListener("click", e => {
  const button = e.target.closest("[data-chat-id]"); if (!button) return;
  if (busy && aborter) aborter.abort(); current = button.dataset.chatId; render(); closeSidebar();
});
$("#clear").addEventListener("click", () => {
  if (confirm("Удалить всю историю чатов на этом устройстве?")) { if (busy && aborter) aborter.abort(); chats = []; current = null; save(); render(); }
});
document.querySelector(".suggestions").addEventListener("click", e => {
  const button = e.target.closest("[data-prompt]"); if (button) ask(button.dataset.prompt);
});
function openSettings() { $("#settingsPanel").hidden = false; }
function closeSettings() { $("#settingsPanel").hidden = true; }
$("#settings").addEventListener("click", openSettings); $("#settingsTop").addEventListener("click", openSettings);
$("#closeSettings").addEventListener("click", closeSettings);
$("#settingsPanel").addEventListener("click", e => { if (e.target.id === "settingsPanel") closeSettings(); });
document.addEventListener("keydown", e => { if (e.key === "Escape") { closeSettings(); closeSidebar(); } });
$("#themeSelect").addEventListener("change", e => { prefs.theme = e.target.value; savePrefs(); });
$("#censorToggle").addEventListener("change", e => { prefs.censor = e.target.checked; savePrefs(); toast(prefs.censor ? "Цензура включена" : "Цензура выключена"); });
messages.addEventListener("click", async e => {
  const button = e.target.closest(".copy-code"); if (!button) return;
  const code = button.closest(".code-wrap")?.querySelector("code")?.textContent || "";
  try { await navigator.clipboard.writeText(code); toast("Код скопирован"); }
  catch { toast("Браузер не разрешил копирование."); }
});
matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => { if (prefs.theme === "system") applyTheme(); });
applyTheme(); render();
fetch("/api/health").then(r => r.json()).then(data => { if (!data.configured) toast("Добавьте GROQ_API_KEY в Environment на Render."); }).catch(() => {});
})();