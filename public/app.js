(() => {
"use strict";
const $ = (s) => document.querySelector(s);
const KEY = "aitestai_chats_v1", PREFS = "aitestai_prefs_v1";
let chats = [];
try { chats = JSON.parse(localStorage.getItem(KEY) || "[]"); if (!Array.isArray(chats)) chats = []; } catch {}
let prefs = { theme: "light", censor: false, responseLength: "normal", responseStyle: "balanced", enterSend: true, fontSize: "normal" };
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
  $("#censorToggle").checked = !!prefs.censor;
  $("#responseLength").value = prefs.responseLength;
  $("#responseStyle").value = prefs.responseStyle;
  $("#enterSendToggle").checked = !!prefs.enterSend;
  $("#fontSizeSelect").value = prefs.fontSize;
  document.documentElement.dataset.fontSize = prefs.fontSize;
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
  if (c) c.messages.forEach(m => appendMessage(m.role, m.content));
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
async function ask(text) {
  if (busy || (!text.trim() && !attached)) return;
  const userText = text.trim();
  const mediaImages = attached?.images || [];
  let c = chat();
  if (!c) { c = { id: Date.now().toString(36), title: "Новый чат", messages: [], updated: Date.now() }; chats.push(c); current = c.id; }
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
      body: JSON.stringify({ messages: c.messages, images: mediaImages, settings: { censor: !!prefs.censor, responseLength: prefs.responseLength, responseStyle: prefs.responseStyle } }),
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
    busy = false; aborter = null; send.disabled = false; send.textContent = "↑";
    c.updated = Date.now(); save(); drawHistory(); input.focus();
  }
}
$("#form").addEventListener("submit", e => { e.preventDefault(); ask(input.value); });
input.addEventListener("input", () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight,180) + "px"; });
input.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && prefs.enterSend) { e.preventDefault(); $("#form").requestSubmit(); } });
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
$("#censorToggle").addEventListener("change", e => { prefs.censor = e.target.checked; savePrefs(); toast(prefs.censor ? "Цензура включена" : "Цензура выключена"); });
$("#responseLength").addEventListener("change", e => { prefs.responseLength = e.target.value; savePrefs(); toast("Длина ответов сохранена"); });
$("#responseStyle").addEventListener("change", e => { prefs.responseStyle = e.target.value; savePrefs(); toast("Стиль общения сохранён"); });
$("#enterSendToggle").addEventListener("change", e => { prefs.enterSend = e.target.checked; savePrefs(); toast(prefs.enterSend ? "Enter отправляет сообщение" : "Enter добавляет новую строку"); });
$("#fontSizeSelect").addEventListener("change", e => { prefs.fontSize = e.target.value; savePrefs(); toast("Размер текста изменён"); });
messages.addEventListener("click", async e => {
  const button = e.target.closest(".copy-code"); if (!button) return;
  const code = button.closest(".code-wrap")?.querySelector("code")?.textContent || "";
  try { await navigator.clipboard.writeText(code); toast("Код скопирован"); }
  catch { toast("Браузер не разрешил копирование."); }
});
matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => { if (prefs.theme === "system") applyTheme(); });

let authClient = null, authMode = "login", authUser = null, authConfigured = false;
const authPanel = $("#authPanel"), authMessage = $("#authMessage"), accountButton = $("#accountButton");
function showAuthMessage(message, type="") { authMessage.textContent = message; authMessage.className = "auth-message" + (type ? " " + type : ""); }
function updateAccountUI(user) {
  authUser = user || null;
  if (accountButton) {
    const label = user ? (user.email || "Аккаунт").split("@")[0].slice(0,18) : "Aitheryn";
    accountButton.querySelector("#accountName").textContent = label;
    accountButton.querySelector("#accountCaption").textContent = user ? (user.email || "Вы вошли") : "Войти в аккаунт";
    accountButton.querySelector("#accountAvatar").textContent = user ? (user.email || "A").charAt(0).toUpperCase() : "A";
    accountButton.setAttribute("aria-label", user ? "Аккаунт " + label : "Войти в аккаунт");
  }
  $("#authTitle").textContent = user ? "Ваш аккаунт" : (authMode === "signup" ? "Создать аккаунт" : "Войти в Aitheryn");
  $("#authProviders").hidden = !!user;
  $("#authForm").hidden = !!user;
  $(".auth-divider").hidden = !!user;
  $(".auth-actions").hidden = !!user;
  $("#authLogout").hidden = !user;
  $(".auth-description").textContent = user ? (user.email || "Вы вошли в аккаунт") : "Войдите, чтобы пользоваться личным аккаунтом.";
}
function openAuth() { authPanel.hidden = false; showAuthMessage(authConfigured ? "" : "Авторизация ещё не подключена. Добавьте SUPABASE_URL и SUPABASE_ANON_KEY в Render Environment.", authConfigured ? "" : "error"); updateAccountUI(authUser); }
function closeAuth() { authPanel.hidden = true; }
function setAuthMode(mode) {
  authMode = mode;
  $("#authTitle").textContent = mode === "signup" ? "Создать аккаунт" : "Войти в Aitheryn";
  $("#authSubmit").textContent = mode === "signup" ? "Зарегистрироваться" : "Войти";
  $("#authMode").textContent = mode === "signup" ? "Уже есть аккаунт? Войти" : "Создать аккаунт";
  $("#authPassword").autocomplete = mode === "signup" ? "new-password" : "current-password";
  showAuthMessage("");
}
async function initAuth() {
  try {
    const response = await fetch("/api/auth-config", { cache: "no-store" });
    const config = await response.json();
    if (!config.configured || !window.supabase?.createClient) {
      accountButton.title = "Для входа настройте Supabase в переменных Render";
      accountButton.addEventListener("click", openAuth);
      showAuthMessage("Авторизация пока не настроена. Добавьте SUPABASE_URL и SUPABASE_ANON_KEY в Render Environment.", "error");
      return;
    }
    authConfigured = true;
    authClient = window.supabase.createClient(config.url, config.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
    const { data } = await authClient.auth.getSession();
    updateAccountUI(data.session?.user);
    authClient.auth.onAuthStateChange((_event, session) => updateAccountUI(session?.user));
  } catch (error) { console.error("Auth initialization:", error); }
}
accountButton.addEventListener("click", openAuth);
$("#closeAuth").addEventListener("click", closeAuth);
authPanel.addEventListener("click", e => { if (e.target === authPanel) closeAuth(); });
$("#authMode").addEventListener("click", () => setAuthMode(authMode === "login" ? "signup" : "login"));
$("#authForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (!authClient) return showAuthMessage("Сначала настройте Supabase в Render Environment.", "error");
  const email = $("#authEmail").value.trim(), password = $("#authPassword").value;
  const submit = $("#authSubmit"); submit.disabled = true; showAuthMessage("Подключаюсь…");
  try {
    const result = authMode === "signup"
      ? await authClient.auth.signUp({ email, password, options: { emailRedirectTo: location.origin } })
      : await authClient.auth.signInWithPassword({ email, password });
    if (result.error) throw result.error;
    if (authMode === "signup" && !result.data.session) showAuthMessage("Проверьте почту и подтвердите регистрацию по ссылке из письма.", "success");
    else { updateAccountUI(result.data.user); showAuthMessage("Вы вошли в аккаунт.", "success"); }
  } catch (error) { showAuthMessage(error.message || "Не удалось выполнить вход.", "error"); }
  finally { submit.disabled = false; }
});
$("#authProviders").addEventListener("click", async e => {
  const button = e.target.closest("[data-provider]"); if (!button) return;
  if (!authClient) return showAuthMessage("Добавьте настройки Supabase в Render Environment.", "error");
  const provider = button.dataset.provider;
  try {
    const { error } = await authClient.auth.signInWithOAuth({ provider, options: { redirectTo: location.origin, ...(provider === "azure" ? { scopes: "email" } : {}) } });
    if (error) throw error;
  } catch (error) { showAuthMessage(error.message || "Не удалось начать вход через провайдера.", "error"); }
});
$("#authReset").addEventListener("click", async () => {
  if (!authClient) return showAuthMessage("Сначала настройте Supabase.", "error");
  const email = $("#authEmail").value.trim();
  if (!email) return showAuthMessage("Сначала укажите электронную почту.", "error");
  const { error } = await authClient.auth.resetPasswordForEmail(email, { redirectTo: location.origin });
  showAuthMessage(error ? error.message : "Если аккаунт существует, письмо для сброса пароля отправлено.", error ? "error" : "success");
});
$("#authLogout").addEventListener("click", async () => {
  if (!authClient) return;
  const { error } = await authClient.auth.signOut();
  if (error) showAuthMessage(error.message, "error");
  else { updateAccountUI(null); setAuthMode("login"); showAuthMessage("Вы вышли из аккаунта."); }
});
\ninitAuth();\napplyTheme(); render();
fetch("/api/health").then(r => r.json()).then(data => { if (!data.configured) toast("Добавьте GROQ_API_KEY в Environment на Render."); }).catch(() => {});
})();