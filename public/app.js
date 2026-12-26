(() => {
"use strict";
const $ = (s) => document.querySelector(s);
const KEY = "aitestai_chats_v1", PREFS = "aitestai_prefs_v1";
let chats = [];
try { chats = JSON.parse(localStorage.getItem(KEY) || "[]"); if (!Array.isArray(chats)) chats = []; } catch {}
let prefs = { theme: "light", responseLength: "normal", responseStyle: "balanced", enterSend: true };
try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem(PREFS) || "{}") }; } catch {}
let current = null, busy = false, aborter = null, attached = null, streamFrame = 0;
const messages = $("#messages"), welcome = $("#welcome"), input = $("#prompt"), send = $("#send");
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(chats)); } catch { toast("Не удалось сохранить историю: заполнено хранилище браузера."); } };
function savePrefs() { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch {} applyTheme(); }
function applyTheme() {
  let theme = prefs.theme;
  if (theme === "system") theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  $("#themeSelect").value = prefs.theme;
  $("#responseLength").value = prefs.responseLength;
  $("#responseStyle").value = prefs.responseStyle;
  $("#enterSendToggle").checked = !!prefs.enterSend;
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
  const query = ($("#chatSearch")?.value || "").trim().toLocaleLowerCase();
  const ordered = [...chats].sort((a,b) => Number(!!b.pinned)-Number(!!a.pinned) || b.updated-a.updated)
    .filter(c => !query || (c.title || "Новый чат").toLocaleLowerCase().includes(query) || c.messages.some(m => (m.content || "").toLocaleLowerCase().includes(query)));
  const addGroup = (label, list) => {
    if (!list.length) return;
    const heading = document.createElement("div"); heading.className = "history-group-label"; heading.textContent = label; fragment.append(heading);
    list.forEach(c => {
      const item = document.createElement("div");
      item.className = "history-item" + (c.id === current ? " active" : "") + (c.pinned ? " pinned" : "");
      const open = document.createElement("button");
      open.type = "button"; open.className = "history-open"; open.textContent = c.title || "Новый чат";
      open.dataset.chatId = c.id; open.title = c.title || "Новый чат";
      const menuButton = document.createElement("button");
      menuButton.type = "button"; menuButton.className = "history-more"; menuButton.textContent = "···";
      menuButton.title = "Действия с чатом"; menuButton.setAttribute("aria-label", menuButton.title);
      menuButton.dataset.menuChat = c.id;
      const menu = document.createElement("div"); menu.className = "history-menu"; menu.hidden = true;
      const makeAction = (action, label) => {
        const button = document.createElement("button"); button.type = "button"; button.className = "history-menu-action";
        button.textContent = label; button.dataset.action = action; button.dataset.chatId = c.id; return button;
      };
      menu.append(makeAction("pin", c.pinned ? "Открепить" : "Закрепить"), makeAction("rename", "Переименовать"), makeAction("delete", "Удалить"));
      item.append(open, menuButton, menu); fragment.append(item);
    });
  };
  if (query) addGroup("Результаты поиска", ordered);
  else {
    addGroup("Закреплённые", ordered.filter(c => c.pinned));
    addGroup("Недавние", ordered.filter(c => !c.pinned));
  }
  if (!ordered.length) {
    const empty = document.createElement("div"); empty.className = "history-empty";
    empty.textContent = query ? "Ничего не найдено" : "Здесь появятся ваши чаты"; fragment.append(empty);
  }
  el.replaceChildren(fragment);
}
function render() {
  const c = chat(); messages.replaceChildren();
  welcome.style.display = c && c.messages.length ? "none" : "block";
  if (c) c.messages.forEach(m => appendMessage(m.role, m.content, m));
  drawHistory();
  requestAnimationFrame(() => { const area = $("#conversation"); area.scrollTop = area.scrollHeight; });
}
function appendMessage(role, content, messageData = null) {
  const row = document.createElement("div"); row.className = "message " + role;
  const bubble = document.createElement("div"); bubble.className = "bubble";
  bubble.innerHTML = role === "user" ? esc(content) : format(content);
  if (role === "user" && Array.isArray(messageData?.previewImages) && messageData.previewImages.length) {
    const gallery = document.createElement("div"); gallery.className = "message-image-gallery";
    messageData.previewImages.forEach((url, index) => {
      const img = document.createElement("img"); img.src = url;
      img.alt = "Прикреплённое изображение " + (index + 1);
      img.loading = "lazy"; gallery.append(img);
    });
    bubble.append(gallery);
  }
  const actions = document.createElement("div"); actions.className = "message-actions";
  const addAction = (action, label, title = label) => {
    const button = document.createElement("button");
    const icons = {
      copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg>',
      edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4M4 20l4-.8L19 8a2.1 2.1 0 0 0-3-3L5 16z"/></svg>',
      up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10v10H4V10zM7 19h9a2 2 0 0 0 2-1.6l1.2-6A2 2 0 0 0 17.2 9H13l.7-3.1A2.4 2.4 0 0 0 11.4 3L7 10z"/></svg>',
      down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 14V4H4v10zM7 5h9a2 2 0 0 1 2 1.6l1.2 6a2 2 0 0 1-2 2.4H13l.7 3.1a2.4 2.4 0 0 1-2.3 2.9L7 14z"/></svg>',
      speak: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4zM16 9a5 5 0 0 1 0 6M18.5 6.5a9 9 0 0 1 0 11"/></svg>',
      retry: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.5 9A7 7 0 0 1 18 6l2 6M4 12l2 6a7 7 0 0 0 12.5-3"/></svg>'
    };
    button.type = "button"; button.innerHTML = icons[action] || label;
    button.title = title; button.dataset.tooltip = title;
    button.setAttribute("aria-label", title); button.dataset.messageAction = action;
    if (messageData?.feedback === action) button.classList.add("selected");
    actions.append(button); return button;
  };
  addAction("copy", "▢", "Копировать");
  if (role === "user") {
    addAction("edit", "✎", "Изменить");
  } else if (role === "assistant") {
    addAction("up", "👍", "Хороший ответ");
    addAction("down", "👎", "Плохой ответ");
    addAction("speak", "🔊", "Озвучить ответ");
    addAction("retry", "↻", "Повторить ответ");
  }
  row.append(bubble, actions); messages.append(row); return bubble;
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
async function makeMessagePreviews(dataUrls) {
  const previews = [];
  for (const url of dataUrls.slice(0, 3)) {
    try {
      const image = new Image();
      image.src = url;
      await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; });
      const scale = Math.min(1, 560 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      previews.push(canvas.toDataURL("image/jpeg", .55));
    } catch {}
  }
  return previews;
}
async function ask(text) {
  if (busy || (!text.trim() && !attached)) return;
  const userText = text.trim();
  const mediaImages = attached?.images || [];
  const previewImages = mediaImages.length ? await makeMessagePreviews(mediaImages) : [];
  let c = chat();
  if (!c) { c = { id: Date.now().toString(36), title: "Новый чат", messages: [], updated: Date.now() }; chats.push(c); current = c.id; }
  let prompt = userText;
  if (attached?.content) prompt += (prompt ? "\n\n" : "") + "[Содержимое файла " + attached.name + "]\n" + attached.content + "\n[Конец файла]";
  else if (attached?.images?.length) prompt += (prompt ? "\n\n" : "") + "[Прикреплён файл: " + attached.name + ". Изучи изображение или кадры видео.]";
  c.messages.push({ role: "user", content: prompt, ...(previewImages.length ? { previewImages } : {}) });
  input.value = ""; input.style.height = "auto";
  attached = null; $("#file").value = ""; setAttachment(null);
  busy = true; send.disabled = false; send.textContent = "■"; send.title = "Остановить генерацию";
  welcome.style.display = "none";
  appendMessage("user", prompt, { previewImages });
  const assistantBubble = appendMessage("assistant", "");
  const assistantRow = assistantBubble.closest(".message");
  assistantRow.classList.add("generating");
  assistantBubble.innerHTML = '<span class="thinking-indicator"><span class="thinking-orb"></span><span class="thinking-label">Думаю</span><span class="thinking-dots"><i></i><i></i><i></i></span></span>';
  aborter = new AbortController();
  let pending = "", full = "", rafQueued = false;
  const paint = () => {
    rafQueued = false;
    if (pending) {
      // Reveal a small slice per frame so even fast network chunks feel like a smooth stream.
      const count = Math.min(7, pending.length);
      full += pending.slice(0, count);
      pending = pending.slice(count);
      assistantRow.classList.remove("generating");
      assistantBubble.innerHTML = format(full);
    }
    const area = $("#conversation"); area.scrollTop = area.scrollHeight;
    if (pending) schedulePaint();
  };
  const schedulePaint = () => { if (!rafQueued) { rafQueued = true; streamFrame = requestAnimationFrame(paint); } };
  const flushPending = () => {
    if (rafQueued) { cancelAnimationFrame(streamFrame); rafQueued = false; }
    if (pending) { full += pending; pending = ""; assistantRow.classList.remove("generating"); assistantBubble.innerHTML = format(full); }
    const area = $("#conversation"); area.scrollTop = area.scrollHeight;
  };
  try {
    const response = await fetch("/api/chat", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: c.messages, images: mediaImages, settings: { responseLength: prefs.responseLength, responseStyle: prefs.responseStyle } }),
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
    // Let the typewriter queue finish before saving the completed answer.
    while (pending.length || rafQueued) await new Promise(resolve => requestAnimationFrame(resolve));
    if (!full && !pending) full = assistantBubble.textContent || "";
    c.messages.push({ role: "assistant", content: full });
    if (c.messages.filter(m => m.role === "user").length === 1 && !c.titleGenerated) await generateChatTitle(c);
  } catch (error) {
    if (error.name === "AbortError") {
      if (full || pending) { flushPending(); c.messages.push({ role: "assistant", content: full }); }
      else { assistantBubble.remove(); }
    } else {
      flushPending(); assistantRow.classList.remove("generating"); const message = error.message || "Неизвестная ошибка.";
      assistantBubble.textContent = message; toast(message);
      c.messages.push({ role: "assistant", content: message });
    }
  } finally {
    busy = false; aborter = null; send.disabled = false; send.textContent = "↑"; send.title = "Отправить";
    c.updated = Date.now(); save(); drawHistory(); input.focus();
  }
}
$("#form").addEventListener("submit", e => { e.preventDefault(); if (busy) { aborter?.abort(); return; } ask(input.value); });
input.addEventListener("input", () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight,180) + "px"; });
input.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && prefs.enterSend) { e.preventDefault(); $("#form").requestSubmit(); } });
$("#new").addEventListener("click", fresh); $("#newtop").addEventListener("click", fresh);
$("#menu").addEventListener("click", () => $("#sidebar").classList.add("open"));
$("#close").addEventListener("click", closeSidebar);
$("#chatSearch").addEventListener("input", drawHistory);
document.addEventListener("click", e => {
  if (!e.target.closest(".history-item")) document.querySelectorAll(".history-menu").forEach(menu => menu.hidden = true);
});
$("#history").addEventListener("click", e => {
  const menuButton = e.target.closest("[data-menu-chat]");
  if (menuButton) {
    const item = menuButton.closest(".history-item"), menu = item.querySelector(".history-menu");
    const wasOpen = !menu.hidden;
    document.querySelectorAll(".history-menu").forEach(other => other.hidden = true);
    menu.hidden = wasOpen; return;
  }
  const actionButton = e.target.closest("[data-action]");
  if (actionButton) {
    const item = chats.find(c => c.id === actionButton.dataset.chatId);
    if (!item) return;
    const action = actionButton.dataset.action;
    if (action === "pin") {
      item.pinned = !item.pinned; item.updated = Date.now(); save(); drawHistory();
      toast(item.pinned ? "Чат закреплён" : "Чат откреплён");
    } else if (action === "rename") {
      const next = prompt("Новое название чата:", item.title || "Новый чат");
      if (next === null) return;
      const title = next.trim().slice(0, 80);
      if (!title) return toast("Название не может быть пустым.");
      item.title = title; item.updated = Date.now(); save(); drawHistory(); toast("Чат переименован");
    } else if (action === "delete") {
      if (!confirm("Удалить чат «" + (item.title || "Новый чат") + "»? Это действие нельзя отменить.")) return;
      chats = chats.filter(c => c.id !== item.id);
      if (current === item.id) { if (busy && aborter) aborter.abort(); current = null; }
      save(); render(); toast("Чат удалён");
    }
    return;
  }
  const button = e.target.closest("[data-chat-id]"); if (!button) return;
  if (busy && aborter) aborter.abort(); current = button.dataset.chatId; render(); closeSidebar();
});
$("#clear").addEventListener("click", () => {
  if (confirm("Удалить всю историю чатов на этом устройстве?")) { if (busy && aborter) aborter.abort(); chats = []; current = null; save(); render(); }
});
document.querySelector(".suggestions").addEventListener("click", e => {
  const button = e.target.closest("[data-prompt]"); if (button) ask(button.dataset.prompt);
});
async function generateChatTitle(c) {
  try {
    const response = await fetch("/api/title", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: c.messages.slice(0, 2) })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Не удалось создать название чата.");
    if (data.title && chats.some(item => item.id === c.id)) {
      c.title = data.title;
      c.titleGenerated = true;
      c.updated = Date.now();
      save(); drawHistory();
    }
  } catch (error) { toast(error.message || "Название чата пока не создано."); }
}
function openSettings() { $("#settingsPanel").hidden = false; }
function closeSettings() { $("#settingsPanel").hidden = true; }
$("#settings").addEventListener("click", openSettings); $("#settingsTop").addEventListener("click", openSettings);
$("#closeSettings").addEventListener("click", closeSettings);
$("#settingsPanel").addEventListener("click", e => { if (e.target.id === "settingsPanel") closeSettings(); });
document.addEventListener("keydown", e => { if (e.key === "Escape") { closeSettings(); closeSidebar(); } });
$("#themeSelect").addEventListener("change", e => { prefs.theme = e.target.value; savePrefs(); });
$("#responseLength").addEventListener("change", e => { prefs.responseLength = e.target.value; savePrefs(); toast("Длина ответов сохранена"); });
$("#responseStyle").addEventListener("change", e => { prefs.responseStyle = e.target.value; savePrefs(); toast("Стиль общения сохранён"); });
$("#enterSendToggle").addEventListener("change", e => { prefs.enterSend = e.target.checked; savePrefs(); toast(prefs.enterSend ? "Enter отправляет сообщение" : "Enter добавляет новую строку"); });
messages.addEventListener("click", async e => {
  const messageAction = e.target.closest("[data-message-action]");
  if (messageAction) {
    const row = messageAction.closest(".message"), c = chat();
    const index = [...messages.querySelectorAll(".message")].indexOf(row);
    const action = messageAction.dataset.messageAction;
    if (!c || index < 0 || !c.messages[index]) return;
    if (action === "copy") {
      try { await navigator.clipboard.writeText(c.messages[index].content || ""); toast("Сообщение скопировано"); }
      catch { toast("Браузер не разрешил копирование."); }
    } else if ((action === "up" || action === "down") && c.messages[index].role === "assistant") {
      c.messages[index].feedback = c.messages[index].feedback === action ? null : action;
      save();
      row.querySelectorAll('[data-message-action="up"],[data-message-action="down"]').forEach(button => {
        button.classList.toggle("selected", button.dataset.messageAction === c.messages[index].feedback);
      });
      toast(c.messages[index].feedback === "up" ? "Спасибо за оценку!" : c.messages[index].feedback === "down" ? "Спасибо, учтём отзыв." : "Оценка отменена.");
    } else if (action === "speak" && c.messages[index].role === "assistant") {
      if (!("speechSynthesis" in window)) return toast("Озвучивание не поддерживается этим браузером.");
      if (window.speechSynthesis.speaking) { window.speechSynthesis.cancel(); return; }
      const utterance = new SpeechSynthesisUtterance(c.messages[index].content || "");
      utterance.lang = "ru-RU"; utterance.rate = 1;
      window.speechSynthesis.speak(utterance);
    } else if (action === "edit" && c.messages[index].role === "user") {
      const next = prompt("Изменить сообщение:", c.messages[index].content || "");
      if (next === null || !next.trim()) return;
      if (busy) aborter?.abort();
      c.messages = c.messages.slice(0, index); save(); render(); ask(next.trim());
    } else if (action === "retry" && c.messages[index].role === "assistant") {
      if (busy) return toast("Дождитесь завершения ответа.");
      const lastUser = [...c.messages].map((m,i)=>({m,i})).reverse().find(x=>x.m.role==="user");
      if (!lastUser) return;
      const userText = lastUser.m.content;
      c.messages = c.messages.slice(0, index);
      if (c.messages[c.messages.length-1]?.role === "user") c.messages.pop();
      save(); render(); ask(userText);
    }
    return;
  }
  const button = e.target.closest(".copy-code"); if (!button) return;
  const code = button.closest(".code-wrap")?.querySelector("code")?.textContent || "";
  try { await navigator.clipboard.writeText(code); toast("Код скопирован"); }
  catch { toast("Браузер не разрешил копирование."); }
});
$("#exportChat").addEventListener("click", () => {
  const c = chat();
  if (!c || !c.messages.length) return toast("Сначала начните переписку.");
  const markdown = "# " + (c.title || "Переписка Aitheryn") + "\n\n" +
    c.messages.map(m => (m.role === "user" ? "## Вы" : "## Aitheryn") + "\n\n" + (m.content || "")).join("\n\n---\n\n");
  const blob = new Blob([markdown], {type:"text/markdown;charset=utf-8"});
  const url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url; link.download = (c.title || "aitheryn-chat").replace(/[^a-z0-9-]+/gi,"-").slice(0,60) + ".md";
  document.body.append(link); link.click(); link.remove(); URL.revokeObjectURL(url);
  toast("Переписка экспортирована");
});
$("#voiceInput").addEventListener("click", () => {
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Speech) return toast("Голосовой ввод не поддерживается этим браузером.");
  const recognition = new Speech(); recognition.lang = "ru-RU"; recognition.interimResults = true;
  let finalText = ""; const baseText = input.value; const button = $("#voiceInput");
  button.classList.add("recording"); button.querySelector("span").textContent = "Слушаю…";
  recognition.onresult = event => {
    let interim = "";
    for (let i=event.resultIndex;i<event.results.length;i++) {
      const transcript = event.results[i][0].transcript;
      if (event.results[i].isFinal) finalText += transcript; else interim += transcript;
    }
    input.value = baseText + (baseText ? " " : "") + finalText + interim;
    input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight,180) + "px";
  };
  recognition.onerror = () => toast("Не удалось распознать речь. Проверьте разрешение микрофона.");
  recognition.onend = () => { button.classList.remove("recording"); button.querySelector("span").textContent = "Голос"; };
  try { recognition.start(); } catch { toast("Голосовой ввод уже запущен."); }
});
matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => { if (prefs.theme === "system") applyTheme(); });

applyTheme(); render();

// Установка Aitheryn как приложения и офлайн-оболочка.
let deferredInstallPrompt = null;
const installButton = $("#installApp");
window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  deferredInstallPrompt = event;
  installButton?.classList.add("install-ready");
});
window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  installButton?.classList.remove("install-ready");
  toast("Aitheryn установлено на устройство.");
});
installButton?.addEventListener("click", async () => {
  if (!deferredInstallPrompt) {
    toast("В меню браузера выберите «Добавить на главный экран» или «Установить приложение».");
    return;
  }
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  installButton.classList.remove("install-ready");
});
if ("serviceWorker" in navigator && location.protocol === "https:") {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}
fetch("/api/health").then(r => r.json()).then(data => { if (!data.configured) toast("Добавьте GROQ_API_KEY в Environment на Render."); }).catch(() => {});
})();