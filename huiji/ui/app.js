"use strict";

// ---------- 小工具 ----------
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const IS_MINI = new URLSearchParams(location.search).has("mini");
const WEEK = "日一二三四五六";
let api = null;

function fmt(sec) {
  const t = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const mm = String(m).padStart(2, "0"), ss = String(s).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
function parseTime(text) {
  const first = String(text || "").replace(/[\[\]()（）]/g, "").replace("：", ":").split(/[–—~～\s-]/)[0];
  const parts = first.split(":").map(Number);
  if (!parts.length || parts.length > 3 || parts.some(isNaN)) return null;
  return parts.reduce((a, b) => a * 60 + b, 0);
}
function speakerLabel(id, names) {
  if (!id) return "";
  if (names && names[id]) return names[id];
  const n = parseInt(String(id).split("_").pop(), 10);
  return isNaN(n) ? id : `說話者 ${n + 1}`;
}
function speakerColor(id) {
  const n = parseInt(String(id).split("_").pop(), 10);
  return `var(--sp${(isNaN(n) ? 0 : n) % 8 + 1})`;
}
function toast(msg, ms = 2600) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.add("hidden"), ms);
}
async function call(name, ...args) {
  try {
    return await api[name](...args);
  } catch (e) {
    toast(`錯誤：${e?.message || e}`, 5000);
    throw e;
  }
}

// ---------- 狀態 ----------
const S = {
  meetings: [],
  selected: null,
  data: null,      // {meeting, transcript, notes, has_audio, video}
  tab: "summary",
  query: "",
  recording: null, // {id, elapsed, paused, levels}
  recMode: localStorage.getItem("recMode") || "both",
  recScreen: localStorage.getItem("recScreen") === "1",
  projects: [],
  activeProject: "",
  defaultSaveDir: "",
  customDefaultSaveDir: "",
  projectFilter: "",
  trEditing: false,
  videoSide: localStorage.getItem("videoSide") || "transcript",
  showCC: localStorage.getItem("showCC") === "1",
  zoom: parseFloat(localStorage.getItem("zoom")) || 1,
  cueSize: parseInt(localStorage.getItem("cueSize"), 10) || 18,
  settingsSec: localStorage.getItem("settingsSec") || "set-ai",
  editing: false,
  trFilter: "",
  trSpeaker: "",
  templates: [],
};
const BUSY = ["queued", "transcribing", "summarizing"];
const hasMedia = () => !!(S.data && (S.data.has_audio || S.data.video));
// 目前內容區顯示哪一種：影片分頁時是右側欄選的（逐字稿／摘要／詳細）
const view = () => (S.tab === "video" ? S.videoSide : S.tab);

// ---------- 專案與會議列表 ----------
const PROJ_COLORS = ["#6db2a1", "#7f9cf5", "#e58bb8", "#f2a65a", "#9fd27a", "#c39bf0"];

function applyProjectsState(p) {
  if (!p) return;
  S.projects = p.projects || [];
  S.activeProject = p.active_project || "";
  S.defaultSaveDir = p.default_save_dir || "";
  if (p.custom_default_save_dir !== undefined) S.customDefaultSaveDir = p.custom_default_save_dir || "";
  if (S.projectFilter && S.projectFilter !== "__default__" && !S.projects.some((x) => x.id === S.projectFilter)) {
    S.projectFilter = "";
  }
  renderProjectFilter();
  renderHomeProjects();
}

async function loadProjects() {
  applyProjectsState(await api.get_projects());
}

function renderProjectFilter() {
  const bar = $("#projectFilter");
  if (!bar) return;
  if (!S.projects.length) { bar.classList.add("hidden"); bar.innerHTML = ""; return; }
  bar.classList.remove("hidden");
  const pill = (id, label, color = "") =>
    `<button class="proj-pill ${S.projectFilter === id ? "active" : ""}" data-proj="${esc(id)}">${color ? `<span class="proj-dot" style="background:${esc(color)}"></span>` : ""}${esc(label)}</button>`;
  bar.innerHTML = pill("", "全部") + pill("__default__", "預設") + S.projects.map((p) => pill(p.id, p.name, p.color)).join("");
}

$("#projectFilter").addEventListener("click", (e) => {
  const b = e.target.closest("[data-proj]");
  if (!b) return;
  S.projectFilter = b.dataset.proj;
  renderProjectFilter();
  loadList();
});

async function loadList() {
  S.meetings = await api.list_meetings(S.query, S.projectFilter);
  renderList();
}

function statusText(m) {
  if (S.recording && S.recording.id === m.id) return `<span class="st-rec">${S.recording.paused ? "已暫停" : "錄音中"}</span>`;
  if (m.status === "error") return `<span class="st-err">失敗</span>`;
  if (BUSY.includes(m.status)) return `<span class="st-work">${esc(m.progress || "處理中")}</span>`;
  if (m.review_count) return `<span class="st-review">待確認 ${m.review_count} 題</span>`;
  return "";
}

function projectTag(m) {
  if (!m.project_label) return "";
  const dot = m.project_color ? `<span class="proj-dot" style="background:${esc(m.project_color)}"></span>` : "";
  return `<span class="proj-tag" title="${esc(m.project_label)}">${dot}${esc(m.project_label)}</span>`;
}

function renderList() {
  const ul = $("#meetingList");
  ul.innerHTML = S.meetings.map((m) => `
    <li data-id="${m.id}" class="${m.id === S.selected ? "active" : ""}">
      <div class="t">${esc(m.title)}</div>
      <div class="s"><span>${m.date.slice(5).replace("-", "/")}</span>${projectTag(m)}${statusText(m)}</div>
      <button class="row-more" data-more="${m.id}" title="更多"></button>
    </li>`).join("") || `<li class="muted" style="cursor:default">${S.query || S.projectFilter ? "沒有符合的會議" : "還沒有會議"}</li>`;
}

$("#meetingList").addEventListener("click", (e) => {
  const more = e.target.closest("[data-more]");
  if (more) {
    e.stopPropagation();
    const id = more.dataset.more;
    popMenu(more, [
      { label: "重新命名", fn: () => renameMeeting(id) },
      { label: "移到專案…", disabled: S.recording?.id === id, fn: () => moveMeetingProject(id) },
      { label: "開啟檔案位置", fn: () => api.open_folder(id) },
      { sep: true },
      { label: "移到垃圾桶", danger: true, disabled: S.recording?.id === id, fn: () => deleteMeeting(id) },
    ]);
    return;
  }
  const li = e.target.closest("li[data-id]");
  if (li) select(li.dataset.id);
});

async function moveMeetingProject(id) {
  const m = S.meetings.find((x) => x.id === id) || S.data?.meeting;
  const cur = m?.project || "";
  const opts = [`<option value="" ${!cur ? "selected" : ""}>預設資料夾（${esc(S.defaultSaveDir)}）</option>`]
    .concat(S.projects.map((p) => `<option value="${esc(p.id)}" ${p.id === cur ? "selected" : ""}>${esc(p.name)}（${esc(p.dir)}）</option>`))
    .join("");
  openModal(`<h3>移到專案資料夾</h3>
    <div class="row"><label class="lbl">選擇目標專案</label><select id="mvProjSel">${opts}</select>
      <div class="help">會議資料夾會連同音檔、影片、逐字稿一起搬過去。</div></div>
    <div class="actions"><button class="btn" data-close>取消</button><button class="btn primary" id="mvProjOk">移動</button></div>`);
  $("#mvProjOk").onclick = async () => {
    const pid = $("#mvProjSel").value;
    closeModal();
    await call("move_meeting_project", id, pid);
    toast("已移動會議資料夾");
    await loadList();
    if (S.selected === id) await select(id, true);
  };
}

function openProjectModal(existing = null, { setActiveDefault = true } = {}) {
  return new Promise((resolve) => {
    let color = existing?.color || PROJ_COLORS[S.projects.length % PROJ_COLORS.length];
    let customDir = !!existing?.dir;
    const baseDir = S.defaultSaveDir || "";
    const suggestDir = (name) => {
      const safe = String(name || "").replace(/[\\/:*?"<>|]/g, " ").trim();
      return safe && baseDir ? `${baseDir.replace(/[\\/]$/, "")}\\${safe}` : baseDir;
    };
    openModal(`<h3>${existing ? "編輯專案" : "新增專案"}</h3>
      <div class="row"><label class="lbl">專案名稱</label>
        <input type="text" id="projName" value="${esc(existing?.name || "")}" placeholder="例如：產品週會、客戶 A"></div>
      <div class="row"><label class="lbl">儲存資料夾</label>
        <div class="input-row"><input type="text" id="projDir" value="${esc(existing?.dir || "")}" placeholder="${esc(baseDir)}"><button class="btn" id="projPickDir">選擇資料夾</button></div>
        <div class="help">留空或照預設會自動在「預設儲存資料夾」下建立同名子資料夾，也可以指定任意位置。</div></div>
      <div class="row"><label class="lbl">標籤顏色</label>
        <div class="color-swatches" id="projColors">${PROJ_COLORS.map((c) =>
          `<button type="button" class="color-swatch ${c === color ? "active" : ""}" data-c="${c}" style="background:${c}"></button>`).join("")}</div></div>
      ${existing ? "" : `<div class="row"><label class="check"><input type="checkbox" id="projSetActive" ${setActiveDefault ? "checked" : ""}>建立後設為目前錄音專案</label></div>`}
      <div class="actions"><button class="btn" id="projCancel">取消</button><button class="btn primary" id="projOk">儲存</button></div>`);
    const nameIn = $("#projName");
    const dirIn = $("#projDir");
    nameIn.oninput = () => { if (!customDir) dirIn.value = suggestDir(nameIn.value); };
    dirIn.oninput = () => { customDir = !!dirIn.value.trim(); };
    $("#projPickDir").onclick = async () => {
      const picked = await call("pick_folder", dirIn.value.trim() || baseDir);
      if (picked) { dirIn.value = picked; customDir = true; }
    };
    $("#projColors").onclick = (e) => {
      const b = e.target.closest("[data-c]");
      if (!b) return;
      color = b.dataset.c;
      document.querySelectorAll("#projColors .color-swatch").forEach((el) => el.classList.toggle("active", el === b));
    };
    const done = (v) => { closeModal(); resolve(v); };
    $("#projCancel").onclick = () => done(null);
    $("#projOk").onclick = async () => {
      const name = nameIn.value.trim();
      if (!name) { nameIn.focus(); toast("請輸入專案名稱"); return; }
      const res = await call("save_project", {
        id: existing?.id || "",
        name,
        dir: dirIn.value.trim(),
        color,
        set_active: existing ? false : !!$("#projSetActive")?.checked,
      });
      applyProjectsState(res);
      await loadList();
      done(res);
    };
    nameIn.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) $("#projOk").click(); };
  });
}

async function renameMeeting(id) {
  const m = S.meetings.find((x) => x.id === id) || S.data?.meeting;
  const t = await promptText("會議標題", m?.title || "", "資料夾名稱也會跟著改。");
  if (t === null || !t.trim()) return;
  await call("update_meeting", id, { title: t.trim() });
  await loadList();
  if (S.selected === id) await select(id, true);
}

async function deleteMeeting(id) {
  if (!await confirmBox("移到垃圾桶？", "之後可以從垃圾桶還原。")) return;
  await call("delete_meeting", id);
  await loadList();
  updateTrashLabel();
  if (S.selected === id) showHome();
}

let searchTimer;
$("#search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { S.query = e.target.value; loadList(); }, 250);
});

async function checkEnv() {
  const env = await api.check_environment();
  const item = (ok, label, detail, goto) => `<div class="env-row"><span class="status ${ok ? "ok" : "bad"}">${ok ? "✓" : "✗"}</span>
    <span class="env-label">${label}</span><span class="muted">${detail}</span><button class="link" data-goto="${goto}">設定</button></div>`;
  const ai = [env.claude && "Claude Code", env.codex && "Codex"].filter(Boolean).join("、");
  $("#envCheck").innerHTML =
    item(env.whisper, "轉錄", env.whisper ? "Faster-Whisper-XXL" : "找不到 Faster-Whisper-XXL，請指定位置", "set-whisper") +
    item(env.opencc, "簡轉繁", env.opencc ? "OpenCC" : "沒有 OpenCC 也能用，但逐字稿會是簡體", "set-whisper") +
    item(env.claude || env.codex, "AI 整理", ai || "請安裝並登入 Claude Code 或 Codex", "set-ai");
}

// ---------- 選取會議 ----------
async function select(id, keepTab = false) {
  const changed = id !== S.selected;
  S.selected = id;
  if (changed) { S.editing = false; S.trEditing = false; S.trFilter = ""; S.trSpeaker = ""; }
  S.data = await api.get_meeting(id);
  if (changed && !keepTab) S.tab = S.data.notes ? "summary" : "transcript";
  showView("detail");
  S.selected = id;
  renderList();
  renderDetail(changed);
}

function renderDetail(changed) {
  const { meeting: m } = S.data;
  const isRec = S.recording && S.recording.id === m.id;
  $("#crumb").textContent = m.title;
  $("#crumb").title = `${m.title}\n點一下改名`;
  renderMeta();
  renderTemplatePicker();

  $("#tabs").classList.toggle("hidden", isRec);
  $("#recPanel").classList.toggle("hidden", !isRec);
  $("#content").classList.toggle("hidden", isRec);
  $("#player").classList.toggle("hidden", isRec || !hasMedia());
  if (S.tab === "video" && !S.data.video) S.tab = "summary";
  const videoTab = !isRec && S.tab === "video";
  $("#videoTab").classList.toggle("hidden", !S.data.video);
  $("#videoPane").classList.toggle("hidden", !videoTab);
  $("#videoSplit").classList.toggle("hidden", !videoTab);
  $("#mediaSplit").classList.toggle("hidden", isRec);
  $("#mediaSplit").classList.toggle("video-tab", videoTab);
  $("#sideTabs").classList.toggle("hidden", !videoTab);
  $("#ccBtn").classList.toggle("hidden", !videoTab || !S.data.transcript?.length);
  $("#metaRow").classList.toggle("hidden", videoTab);
  for (const b of document.querySelectorAll("#sideTabs button")) b.classList.toggle("active", b.dataset.side === S.videoSide);
  const sideW = localStorage.getItem("size.videoSidebar");
  $("#contentWrap").style.width = videoTab && sideW ? `${sideW}px` : "";
  if (changed) $("#contentWrap").scrollTop = 0;
  if (isRec) {
    // 錄音中不需要播放器：把上一場會議的影片停掉、清掉
    if (S.playerSrc) { audio.pause(); audio.removeAttribute("src"); audio.load(); S.playerSrc = ""; }
    renderRecPanel(changed);
    return;
  }

  const review = S.data.notes?.reviewItems?.length || 0;
  for (const b of document.querySelectorAll("#tabs button")) {
    b.classList.toggle("active", b.dataset.tab === S.tab);
    if (b.dataset.tab === "review") b.innerHTML = `待確認${review ? `<span class="badge">${review}</span>` : ""}`;
  }
  syncPlayer();
  renderMarks();
  renderContent();
}

function renderMeta() {
  const { meeting: m, transcript } = S.data;
  const d = new Date(m.date + "T00:00");
  const parts = [`<span>${m.date} 星期${WEEK[d.getDay()]}</span>`];
  if (m.duration) parts.push(`<span>${Math.max(1, Math.round(m.duration / 60))} 分鐘</span>`);
  const ids = [...new Set((transcript || []).map((s) => s.speaker).filter(Boolean))].sort();
  for (const id of ids)
    parts.push(`<button class="chip" data-sp="${id}" style="color:${speakerColor(id)}" title="點一下改名">${esc(speakerLabel(id, m.speakers))}</button>`);
  $("#meta").innerHTML = parts.join("");
}

$("#meta").addEventListener("click", (e) => {
  const b = e.target.closest("[data-sp]");
  if (b) renameSpeaker(b.dataset.sp);
});

async function renameSpeaker(id) {
  const m = S.data.meeting;
  const name = await promptText("說話者名稱", speakerLabel(id, m.speakers), "改完後，逐字稿和匯出都會使用新名稱。重新整理會議紀錄時 AI 也會用這個名字。");
  if (name === null) return;
  const speakers = { ...m.speakers, [id]: name.trim() };
  if (!name.trim()) delete speakers[id];
  S.data.meeting = await call("update_meeting", m.id, { speakers });
  renderMeta();
  renderContent();
  setupSubtitles();
}

function renderTemplatePicker() {
  const sel = $("#templateSel");
  sel.innerHTML = S.templates.map((t) => `<option value="${t.id}" title="${esc(t.description)}">${esc(t.name)}</option>`).join("");
  sel.value = S.data.meeting.template || "general";
}

$("#templateSel").addEventListener("change", async (e) => {
  const m = S.data.meeting;
  S.data.meeting = await call("update_meeting", m.id, { template: e.target.value });
  if (S.data.notes && !BUSY.includes(m.status)) {
    const ok = await confirmBox("用新範本重新整理？", "會用新的範本重新產生會議紀錄，目前的紀錄會被取代。");
    if (ok) { await call("regenerate_notes", m.id); refresh(); }
  }
});

$("#crumb").addEventListener("click", () => renameMeeting(S.selected));

// ---------- 分頁 ----------
$("#tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-tab]");
  if (!b) return;
  S.tab = b.dataset.tab;
  S.editing = false;
  renderDetail(false);
});

function tsBtn(time) {
  if (!time) return "";
  return `<button class="ts" data-t="${esc(time)}">${esc(time)}</button>`;
}

function editable(text, path) {
  return S.editing ? `<span contenteditable="true" data-path="${path}">${esc(text)}</span>` : esc(text);
}

function itemList(items, path) {
  if (!items?.length) return "";
  return `<ul class="items">${items.map((it, i) => `<li>${editable(it.text, `${path}.${i}.text`)}${tsBtn(it.time)}</li>`).join("")}</ul>`;
}

function renderContent() {
  const el = $("#content");
  const { meeting: m, notes, transcript } = S.data;

  if (BUSY.includes(m.status) && !(view() === "transcript" && transcript) && !(view() === "notes")) {
    el.innerHTML = `<div class="status-card"><div class="spinner"></div><h3>${esc(m.progress || "處理中")}</h3>
      <p>${m.status === "transcribing" ? "轉錄需要一點時間，可以先去做別的事。" : m.status === "queued" ? "等前一場會議處理完就會開始。" : "AI 正在整理會議紀錄，大約需要 30 秒到 2 分鐘。"}</p>
      <button class="btn" data-act="cancel">取消</button></div>`;
    return;
  }
  if (m.status === "error" && view() !== "notes" && !(view() === "transcript" && transcript)) {
    el.innerHTML = `<div class="status-card"><h3>處理失敗</h3><pre>${esc(m.error)}</pre>
      <button class="btn primary" data-act="retry">重試</button></div>`;
    return;
  }

  if (view() === "transcript") return renderTranscript();
  if (view() === "notes") return renderNotesTab();

  if (transcript && !transcript.length) {
    el.innerHTML = `<div class="status-card"><h3>沒有辨識到說話內容</h3>
      <p>這段錄音裡沒有偵測到人聲。請確認錄音來源（麥克風／電腦聲音）是否正確。</p></div>`;
    return;
  }
  if (!notes) {
    el.innerHTML = `<div class="status-card"><h3>還沒有會議紀錄</h3>
      <p>${transcript ? (m.error ? esc(m.error) : "逐字稿已完成，可以請 AI 整理成會議紀錄。") : "還沒有逐字稿。"}</p>
      <button class="btn primary" data-act="${transcript ? "renotes" : "retry"}">${transcript ? "整理會議紀錄" : "開始轉錄"}</button></div>`;
    return;
  }

  const tools = `<div class="content-tools">${usageLine(m)}${S.editing
    ? `<button class="link" data-act="cancel-edit">取消</button><button class="link" data-act="save-edit">儲存</button>`
    : `<button class="link" data-act="copy-md">複製 Markdown</button><button class="link" data-act="edit"><span class="ico edit"></span> 編輯</button>`}</div>`;

  if (view() === "summary") {
    let html = tools;
    if (notes.summary?.length) html += `<h2>摘要</h2>${itemList(notes.summary, "summary")}`;
    if (notes.decisions?.length) html += `<h2>決議</h2>${itemList(notes.decisions, "decisions")}`;
    if (notes.actionItems?.length) {
      html += `<h2>待辦</h2><table class="actions"><tr><th>負責人</th><th>事項</th><th>期限</th></tr>${notes.actionItems.map((a, i) => `
        <tr><td class="owner">${editable(a.owner, `actionItems.${i}.owner`) || '<span class="muted">—</span>'}</td>
        <td>${editable(a.task, `actionItems.${i}.task`)}${tsBtn(a.time)}</td>
        <td class="due">${editable(a.due, `actionItems.${i}.due`) || '<span class="muted">—</span>'}</td></tr>`).join("")}</table>`;
    }
    if (notes.openQuestions?.length) html += `<h2>未決問題</h2>${itemList(notes.openQuestions, "openQuestions")}`;
    if (html === tools) html += `<p class="muted">這個範本沒有摘要段落，請看「詳細」。</p>`;
    el.innerHTML = html;
  } else if (view() === "details") {
    let html = tools;
    for (const [ci, c] of (notes.custom || []).entries())
      if (c.items?.length) html += `<h2>${esc(c.title)}</h2>${itemList(c.items, `custom.${ci}.items`)}`;
    if (notes.topics?.length) {
      html += `<h2>議題詳細</h2>`;
      for (const [ti, t] of notes.topics.entries())
        html += `<h3>${editable(t.title, `topics.${ti}.title`)}${tsBtn(t.start)}</h3>${itemList(t.points, `topics.${ti}.points`)}`;
    }
    if (html === tools) html += `<p class="muted">這個範本沒有詳細段落。</p>`;
    el.innerHTML = html;
  } else if (view() === "review") {
    renderReview();
  }
}

function usageLine(m) {
  const log = m.ai_usage || [];
  if (!log.length) return `<span class="spacer"></span>`;
  const n = (x) => (x == null ? "?" : Number(x).toLocaleString());
  const one = (u) => `${u.kind}：${u.model || "未知模型"}${u.effort ? `（${u.effort}）` : ""}・` + (u.input_tokens != null
    ? `輸入 ${n(u.input_tokens)}／輸出 ${n(u.output_tokens)} tokens`
    : u.total_tokens != null ? `${n(u.total_tokens)} tokens` : "用量不明");
  const last = log[log.length - 1];
  const total = log.reduce((a, u) => a + (u.input_tokens || 0) + (u.output_tokens || 0) + (u.total_tokens || 0), 0);
  const title = log.map((u) => `${u.at.replace("T", " ")}　${one(u)}`).join("\n") + `\n\n這場會議累計 ${n(total)} tokens`;
  return `<span class="usage" title="${esc(title)}">${esc(one(last))}</span><span class="spacer"></span>`;
}

// ---------- 逐字稿 ----------
function renderTranscript() {
  const el = $("#content");
  const { meeting: m, transcript } = S.data;
  if (transcript && !transcript.length && !S.trFilter) {
    el.innerHTML = `<div class="status-card"><h3>沒有辨識到說話內容</h3><p>這段錄音裡沒有偵測到人聲。</p></div>`;
    return;
  }
  if (!transcript) {
    el.innerHTML = `<div class="status-card"><h3>還沒有逐字稿</h3><button class="btn primary" data-act="retry">開始轉錄</button></div>`;
    return;
  }
  const ids = [...new Set(transcript.map((s) => s.speaker).filter(Boolean))].sort();
  el.innerHTML = `
    <div class="tr-tools">
      <div class="search"><span class="search-icon"></span><input id="trSearch" placeholder="搜尋逐字稿" value="${esc(S.trFilter)}"></div>
      ${ids.length ? `<select id="trSpeaker"><option value="">所有說話者</option>${ids.map((id) =>
        `<option value="${id}" ${S.trSpeaker === id ? "selected" : ""}>${esc(speakerLabel(id, m.speakers))}</option>`).join("")}</select>` : ""}
      <div class="spacer"></div>
      ${S.trEditing
        ? `<button class="btn" data-act="tr-cancel">取消</button><button class="btn primary" data-act="tr-save">儲存逐字稿</button>`
        : `<button class="btn" data-act="tr-edit"><span class="ico edit"></span>修改逐字稿</button>`}
    </div>
    ${S.trEditing ? `<p class="hint">直接點文字修改錯字；說話者可以用下拉選單改。存檔後可以選擇要不要用新的逐字稿重新整理會議紀錄。</p>` : ""}
    <div id="trRows" class="${S.trEditing ? "editing" : ""}"></div>`;
  renderTranscriptRows();
  const input = $("#trSearch");
  input.addEventListener("input", () => { S.trFilter = input.value; renderTranscriptRows(); });
  $("#trSpeaker")?.addEventListener("change", (e) => { S.trSpeaker = e.target.value; renderTranscriptRows(); });
}

function renderTranscriptRows() {
  const { meeting: m, transcript } = S.data;
  const q = S.trFilter.trim().toLowerCase();
  const hl = (text) => {
    const safe = esc(text);
    if (!q) return safe;
    const re = new RegExp(esc(q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    return safe.replace(re, (x) => `<mark>${x}</mark>`);
  };
  const rows = transcript.map((s, i) => ({ s, i }))
    .filter(({ s }) => (!S.trSpeaker || s.speaker === S.trSpeaker) && (!q || s.text.toLowerCase().includes(q)));
  const ids = [...new Set(transcript.map((s) => s.speaker).filter(Boolean))].sort();
  const who = (s, i) => S.trEditing
    ? `<select class="who-sel" data-i="${i}">${ids.map((id) => `<option value="${id}" ${id === s.speaker ? "selected" : ""}>${esc(speakerLabel(id, m.speakers))}</option>`).join("")}
        <option value="" ${s.speaker ? "" : "selected"}>（不指定）</option></select>`
    : `<div class="who" style="color:${speakerColor(s.speaker)}">${esc(speakerLabel(s.speaker, m.speakers))}</div>`;
  $("#trRows").innerHTML = rows.map(({ s, i }) => `
    <div class="tr-row" data-i="${i}">
      <button class="ts" data-sec="${s.start}">${fmt(s.start)}</button>
      ${who(s, i)}
      <div class="txt" ${S.trEditing ? `contenteditable="true" data-i="${i}"` : ""}>${S.trEditing ? esc(s.text) : hl(s.text)}</div>
    </div>`).join("") || `<p class="muted">沒有符合的段落</p>`;
  highlightNow(true);
}

async function saveTranscript() {
  const tr = structuredClone(S.data.transcript);
  for (const el of document.querySelectorAll("#trRows .txt[data-i]")) tr[+el.dataset.i].text = el.innerText.replace(/\s+/g, " ").trim();
  for (const el of document.querySelectorAll("#trRows .who-sel")) tr[+el.dataset.i].speaker = el.value || null;
  await call("save_transcript", S.selected, tr);
  S.trEditing = false;
  await select(S.selected, true);
  toast("逐字稿已儲存");
  if (S.data.notes && await confirmBox("要用修改後的逐字稿重新整理會議紀錄嗎？", "目前的會議紀錄會被取代。")) {
    await call("regenerate_notes", S.selected);
    refresh();
  }
}

// ---------- 待確認 ----------
function renderReview() {
  const items = S.data.notes.reviewItems || [];
  if (!items.length) {
    $("#content").innerHTML = `<div class="status-card"><h3>沒有待確認的問題</h3><p>AI 對這份紀錄沒有疑問。</p></div>`;
    return;
  }
  $("#content").innerHTML = `<div class="review">
    <div class="review-head">
      <p class="hint">AI 不確定的地方列在這裡。內容沒錯就按「正確」；要更正的話直接輸入正確的內容。留空的題目會保留到下次。</p>
      <button class="btn" data-act="review-all-ok">全部正確</button>
    </div>
    ${items.map((r, i) => `<div class="review-item" data-i="${i}"><div class="q">${esc(r.question)}${tsBtn(r.time)}</div>
      <div class="review-answer">
        <button class="btn ok-btn" data-act="review-ok" data-i="${i}"><span class="ico check"></span>正確</button>
        <input data-i="${i}" placeholder="或輸入更正的內容，例如：負責人是阿杰">
      </div></div>`).join("")}
    <div class="review-foot"><span class="muted" id="reviewSummary"></span><button class="btn primary" data-act="answer">送出</button></div></div>`;
  updateReviewSummary();
}

function reviewState() {
  const items = S.data.notes.reviewItems;
  const confirmed = [], answers = [];
  for (const el of document.querySelectorAll(".review-item")) {
    const r = items[+el.dataset.i];
    const text = el.querySelector("input").value.trim();
    if (el.classList.contains("confirmed")) confirmed.push(r.question);
    else if (text) answers.push({ ...r, answer: text });
  }
  return { confirmed, answers };
}

function updateReviewSummary() {
  const { confirmed, answers } = reviewState();
  const parts = [];
  if (confirmed.length) parts.push(`${confirmed.length} 題正確`);
  if (answers.length) parts.push(`${answers.length} 題要更正（會請 AI 修改紀錄）`);
  $("#reviewSummary").textContent = parts.join("、");
  const btn = document.querySelector('[data-act="answer"]');
  btn.textContent = answers.length ? "送出並修正紀錄" : "送出";
  btn.disabled = !confirmed.length && !answers.length;
}

$("#content").addEventListener("input", (e) => {
  const item = e.target.closest(".review-item");
  if (!item) return;
  if (e.target.value.trim()) item.classList.remove("confirmed");
  updateReviewSummary();
});

async function submitReview() {
  const { confirmed, answers } = reviewState();
  if (!confirmed.length && !answers.length) return;
  const btn = document.querySelector('[data-act="answer"]');
  btn.disabled = true; btn.textContent = answers.length ? "AI 修正中…" : "儲存中…";
  try {
    await call("answer_review", S.selected, answers, confirmed);
    toast(answers.length ? "已依回答修正紀錄" : "已確認");
  } finally {
    await select(S.selected, true);
    loadList();
  }
}

// ---------- 筆記分頁 ----------
function renderNotesTab() {
  const m = S.data.meeting;
  const marks = (m.bookmarks || []).map((b) => `<li><span class="ico star"></span><button class="ts" data-sec="${b.time}" style="padding:0">${fmt(b.time)}</button>${esc(b.label || "")}</li>`).join("");
  $("#content").innerHTML = `<div class="notes-tab">
    <h2>我的筆記</h2><p class="hint">這裡的內容在整理會議紀錄時會優先納入。修改後按「重新整理會議紀錄」才會反映到紀錄裡。</p>
    <textarea id="userNotes" spellcheck="false">${esc(m.user_notes || "")}</textarea>
    ${marks ? `<h2>重點標記</h2><ul class="marks">${marks}</ul>` : ""}</div>`;
  $("#userNotes").addEventListener("change", async (e) => {
    S.data.meeting = await call("update_meeting", m.id, { user_notes: e.target.value });
    toast("筆記已儲存");
  });
}

// ---------- 編輯會議紀錄 ----------
async function saveEdits() {
  const notes = structuredClone(S.data.notes);
  for (const el of document.querySelectorAll("[data-path]")) {
    const keys = el.dataset.path.split(".");
    let obj = notes;
    for (const k of keys.slice(0, -1)) obj = obj[k];
    obj[keys.at(-1)] = el.innerText.trim();
  }
  await call("save_notes", S.selected, notes);
  S.data.notes = notes;
  S.editing = false;
  renderContent();
  toast("已儲存");
}

// ---------- 內容區的按鈕 ----------
$("#content").addEventListener("click", async (e) => {
  const ts = e.target.closest(".ts");
  if (ts) {
    const sec = ts.dataset.sec !== undefined ? +ts.dataset.sec : parseTime(ts.dataset.t);
    if (sec !== null) seek(sec, true);
    return;
  }
  const act = e.target.closest("[data-act]")?.dataset.act;
  const id = S.selected;
  if (act === "cancel") { await call("cancel", id); refresh(); }
  else if (act === "retry") { await call("process", id); refresh(); }
  else if (act === "renotes") { await call("regenerate_notes", id); refresh(); }
  else if (act === "edit") { S.editing = true; renderContent(); }
  else if (act === "cancel-edit") { S.editing = false; renderContent(); }
  else if (act === "save-edit") saveEdits();
  else if (act === "answer") submitReview();
  else if (act === "review-ok") {
    const item = e.target.closest(".review-item");
    item.classList.toggle("confirmed");
    if (item.classList.contains("confirmed")) item.querySelector("input").value = "";
    updateReviewSummary();
  }
  else if (act === "review-all-ok") {
    document.querySelectorAll(".review-item").forEach((el) => { el.classList.add("confirmed"); el.querySelector("input").value = ""; });
    updateReviewSummary();
  }
  else if (act === "tr-edit") { S.trEditing = true; renderContent(); }
  else if (act === "tr-cancel") { S.trEditing = false; renderContent(); }
  else if (act === "tr-save") saveTranscript();
  else if (act === "copy-md") { await navigator.clipboard.writeText(await api.markdown(id, false)); toast("已複製 Markdown"); }
});

// ---------- 匯出、更多 ----------
async function exportAs(kind) {
  const path = await call("export", S.selected, kind);
  if (path) toast(`已匯出：${path}`);
}
$("#exportBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  const id = S.selected;
  const d = S.data;
  const items = [
    { title: "會議紀錄" },
    { label: "會議紀錄（.md）", disabled: !d.notes, fn: () => exportAs("notes") },
    { label: "會議紀錄＋逐字稿（.md）", disabled: !d.notes, fn: () => exportAs("all") },
    { label: "逐字稿（.md）", disabled: !d.transcript, fn: () => exportAs("transcript") },
    { label: "複製會議紀錄（Markdown）", disabled: !d.notes, fn: async () => { await navigator.clipboard.writeText(await api.markdown(id, false)); toast("已複製"); } },
    { title: "字幕" },
    { label: "YouTube 用（.srt，不含說話者）", disabled: !d.transcript, fn: () => exportAs("srt_plain") },
    { label: "含說話者名稱（.srt）", disabled: !d.transcript, fn: () => exportAs("srt") },
    { title: "影片與音檔" },
  ];
  if (d.video) items.push({ label: `影片（.${d.video.split(".").pop()}）`, fn: () => exportAs("video") });
  items.push({ label: "音檔（.m4a）", disabled: !d.has_audio, fn: () => exportAs("audio") });
  popMenu(e.currentTarget, items);
});
$("#moreBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  const id = S.selected;
  const busy = BUSY.includes(S.data?.meeting.status);
  popMenu(e.currentTarget, [
    { label: "重新命名", fn: () => renameMeeting(id) },
    { label: "移到專案…", disabled: busy || S.recording?.id === id, fn: () => moveMeetingProject(id) },
    { label: "重新整理會議紀錄", disabled: busy || !S.data.transcript, fn: async () => {
      if (await confirmBox("重新整理會議紀錄？", "目前的紀錄（包含你編輯過的內容）會被取代。")) { await call("regenerate_notes", id); refresh(); }
    } },
    { label: "重新轉錄", disabled: busy, fn: async () => {
      if (await confirmBox("重新轉錄？", "逐字稿與會議紀錄都會重新產生，你修改過的逐字稿也會被取代。說話者名稱會保留，但編號可能對不上。")) { await call("retranscribe", id); refresh(); }
    } },
    { label: "開啟檔案位置", fn: () => api.open_folder(id) },
    { sep: true },
    { label: "移到垃圾桶", danger: true, fn: () => deleteMeeting(id) },
  ]);
});

// ---------- 播放器 ----------
const audio = $("#audio");
// 這場會議應該播哪個檔案（每場錄影的檔名都是 recording.mp4，所以一定要連會議 id 一起比對）
const mediaUrl = () => (hasMedia() ? `/media/${S.selected}/${S.data.video || "audio.m4a"}` : "");
function syncPlayer() {
  const want = mediaUrl();
  if (S.playerSrc !== want) setupPlayer();
  else if (S.data.video && S.data.transcript?.length && !audio.querySelector("track")) setupSubtitles();
}
function setupPlayer() {
  S.playerSrc = mediaUrl();
  if (!S.playerSrc) { audio.removeAttribute("src"); audio.load(); return; }
  audio.src = S.playerSrc;
  setupSubtitles();
  audio.playbackRate = +$("#rateSel").value;
  $("#trackFill").style.width = "0";
  $("#curTime").textContent = "00:00";
  $("#durTime").textContent = fmt(S.data.meeting.duration);
}
function renderMarks() {
  const dur = S.data.meeting.duration || audio.duration || 0;
  $("#trackMarks").innerHTML = dur ? (S.data.meeting.bookmarks || [])
    .map((b) => `<i style="left:${(b.time / dur) * 100}%"></i>`).join("") : "";
}
function seek(sec, play) {
  if (!hasMedia()) return;
  audio.currentTime = sec;
  if (play) audio.play();
}
$("#playBtn").addEventListener("click", () => (audio.paused ? audio.play() : audio.pause()));
audio.addEventListener("play", () => $("#playBtn").classList.add("playing"));
audio.addEventListener("pause", () => $("#playBtn").classList.remove("playing"));
audio.addEventListener("loadedmetadata", () => { $("#durTime").textContent = fmt(audio.duration); renderMarks(); });
audio.addEventListener("timeupdate", () => {
  const d = audio.duration || S.data?.meeting.duration || 1;
  $("#curTime").textContent = fmt(audio.currentTime);
  $("#trackFill").style.width = `${(audio.currentTime / d) * 100}%`;
  highlightNow(false);
});
$("#track").addEventListener("click", (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  const d = audio.duration || S.data.meeting.duration;
  if (d) seek(((e.clientX - r.left) / r.width) * d, false);
});
$("#rateSel").addEventListener("change", (e) => { audio.playbackRate = +e.target.value; });
$("#sideTabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-side]");
  if (!b) return;
  S.videoSide = b.dataset.side;
  localStorage.setItem("videoSide", S.videoSide);
  S.editing = false;
  $("#contentWrap").scrollTop = 0;
  renderDetail(false);
});

let lastNow = -1;
function highlightNow(force) {
  if (view() !== "transcript" || !S.data?.transcript) return;
  const t = audio.currentTime;
  const tr = S.data.transcript;
  let idx = -1;
  for (let i = 0; i < tr.length; i++) { if (tr[i].start <= t + 0.05) idx = i; else break; }
  if (idx === lastNow && !force) return;
  lastNow = idx;
  document.querySelectorAll(".tr-row.now").forEach((r) => r.classList.remove("now"));
  const row = document.querySelector(`.tr-row[data-i="${idx}"]`);
  if (row && !audio.paused) {
    row.classList.add("now");
    row.scrollIntoView({ block: "nearest", behavior: "smooth" });
  } else if (row) row.classList.add("now");
}

// ---------- 錄音 ----------
const MODES = { both: "麥克風＋電腦聲音（線上會議）", mic: "只錄麥克風（實體會議）", system: "只錄電腦聲音" };

$("#recBtn").addEventListener("click", startRecording);
$("#recModeBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  const items = Object.entries(MODES).map(([k, v]) => ({ label: (S.recMode === k ? "✓ " : "　") + v, fn: () => {
    S.recMode = k; localStorage.setItem("recMode", k); toast(`錄音來源：${v}`); renderHomeMode();
  } }));
  items.push({ sep: true }, { label: (S.recScreen ? "✓ " : "　") + "同時錄製螢幕", fn: () => {
    S.recScreen = !S.recScreen; localStorage.setItem("recScreen", S.recScreen ? "1" : "0");
    $("#homeScreen").checked = S.recScreen; $("#homeSource").disabled = !S.recScreen;
    toast(S.recScreen ? "錄音時會同時錄製螢幕（可以在首頁選擇要錄哪個螢幕或視窗）" : "只錄聲音");
    updateRecTooltip();
  } });
  popMenu(e.currentTarget, items);
});

async function startRecording() {
  if (S.recording) return;
  const m = await call("start_recording", S.recMode, S.recScreen, "", S.activeProject);
  S.recording = { id: m.id, elapsed: 0, paused: false, levels: {} };
  recNotesLoaded = null;
  recNotesDirty = false;
  $("#recGroup").classList.add("hidden");
  $("#recLive").classList.remove("hidden");
  await loadList();
  await select(m.id);
}

async function stopRecording() {
  if (!S.recording || S.stopping) return;
  const id = S.recording.id;
  S.stopping = true;
  try {
    if (recNotesDirty) await saveRecNotes();
    await call("stop_recording", true);
    await recordingEnded(id);
  } finally {
    S.stopping = false;
  }
}
// 錄音結束（在主視窗或小視窗按停止）：回到這場會議的逐字稿
async function recordingEnded(id) {
  S.recording = null;
  $("#recGroup").classList.remove("hidden");
  $("#recLive").classList.add("hidden");
  S.tab = "transcript";
  await loadList();
  await select(id, true);
}
$("#miniBtn").addEventListener("click", () => call("show_float"));
$("#floatBtn").addEventListener("click", () => call("show_float"));
$("#homeFloat").addEventListener("click", () => call("show_float"));
$("#stopBtn").addEventListener("click", stopRecording);
$("#sideStop").addEventListener("click", stopRecording);

$("#pauseBtn").addEventListener("click", async () => {
  if (!S.recording) return;
  if (S.recording.paused) await call("resume_recording"); else await call("pause_recording");
  S.recording.paused = !S.recording.paused;
  updateRecUI();
});

async function addMark() {
  if (!S.recording) return;
  const t = await call("add_bookmark", "");
  toast(`已標記 ${fmt(t)}`);
  S.data = await api.get_meeting(S.recording.id);
  renderRecMarks();
}
$("#markBtn").addEventListener("click", addMark);

let recNotesLoaded = null;
let recNotesDirty = false;
function renderRecPanel(changed) {
  for (const id of ["#micMeter", "#sysMeter"])
    if (!$(id).children.length) $(id).innerHTML = "<i></i>".repeat(16);
  if (recNotesLoaded !== S.data.meeting.id) {
    $("#recNotes").value = S.data.meeting.user_notes || "";
    recNotesLoaded = S.data.meeting.id;
    recNotesDirty = false;
  }
  renderRecMarks();
  updateRecUI();
}
function renderRecMarks() {
  const marks = S.data.meeting.bookmarks || [];
  $("#recMarks").innerHTML = marks.length
    ? marks.map((b) => `<li><span class="ico star"></span><span class="ts" style="padding:0">${fmt(b.time)}</span></li>`).join("")
    : `<li class="muted">還沒有標記</li>`;
}
function updateRecTooltip() {
  $("#recBtn").title = `開始錄音${S.recScreen ? "＋螢幕" : ""}（Ctrl+Shift+R）`;
}
updateRecTooltip();

function updateRecUI() {
  const r = S.recording;
  if (!r) return;
  const badge = $("#screenBadge");
  badge.classList.toggle("hidden", !r.screen);
  badge.classList.toggle("bad", r.screen && !r.screen_ok);
  const src = r.screen_name ? `：${r.screen_name}` : "";
  badge.textContent = r.screen && !r.screen_ok ? `螢幕錄影中斷${src}` : r.paused ? "螢幕錄影已暫停" : `螢幕錄影中${src}`;
  const t = fmt(r.elapsed);
  $("#sideTimer").textContent = t;
  $("#recLive").classList.toggle("paused", r.paused);
  if (S.selected !== r.id) return;
  $("#recTimer").textContent = t;
  $("#recState").textContent = r.paused ? "已暫停" : "錄音中";
  $("#recPanel").classList.toggle("paused", r.paused);
  $("#pauseBtn").innerHTML = r.paused ? `<span class="ico play"></span>繼續` : `<span class="ico pause"></span>暫停`;
  setMeter("#micMeter", r.levels?.mic);
  setMeter("#sysMeter", r.levels?.system);
  updateAudioToggles(r);
}
// 錄音中隨時打開／關掉麥克風、電腦聲音（像 OBS 的靜音鈕）
const AUDIO_NAMES = { mic: "麥克風", system: "電腦聲音" };
function updateAudioToggles(r) {
  for (const b of document.querySelectorAll(".audio-toggle")) {
    const on = !!r.enabled?.[b.dataset.kind];
    b.classList.toggle("off", !on);
    b.closest(".meter-row")?.classList.toggle("off", !on);
    b.title = `${AUDIO_NAMES[b.dataset.kind]}：${on ? "錄音中，按一下關掉" : "已關掉，按一下打開"}`;
  }
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest(".audio-toggle");
  if (!b || !S.recording) return;
  const kind = b.dataset.kind, on = !S.recording.enabled?.[kind];
  S.recording.enabled = await call("set_audio_enabled", kind, on);
  updateAudioToggles(S.recording);
  if (!IS_MINI) toast(`${AUDIO_NAMES[kind]}${on ? "已打開" : "已關掉，這段時間會錄成靜音"}`, 1600);
});
function setMeter(sel, level) {
  const bars = $(sel).children;
  const on = Math.round((level || 0) * bars.length);
  for (let i = 0; i < bars.length; i++) {
    bars[i].classList.toggle("on", i < on);
    bars[i].classList.toggle("hot", i >= bars.length - 3);
  }
}

// 錄音筆記：換行時自動加上錄音時間
$("#recNotes").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || !S.recording || e.isComposing) return;
  e.preventDefault();
  const ta = e.target;
  const stamp = `\n[${fmt(S.recording.elapsed)}] `;
  ta.setRangeText(stamp, ta.selectionStart, ta.selectionEnd, "end");
});
$("#recNotes").addEventListener("focus", (e) => {
  if (!e.target.value && S.recording) e.target.value = `[${fmt(S.recording.elapsed)}] `;
});
let notesTimer;
$("#recNotes").addEventListener("input", () => { recNotesDirty = true; clearTimeout(notesTimer); notesTimer = setTimeout(saveRecNotes, 800); });
async function saveRecNotes() {
  clearTimeout(notesTimer);
  if (!S.recording) return;
  recNotesDirty = false;
  await api.update_meeting(S.recording.id, { user_notes: $("#recNotes").value });
}

// ---------- 匯入 ----------
async function importFiles() {
  const ids = await call("import_files");
  if (ids?.length) { toast(`已匯入 ${ids.length} 個檔案，開始轉錄`); await loadList(); select(ids[0]); }
}
$("#importBtn").addEventListener("click", importFiles);

// ---------- 輪詢 ----------
let tick = 0;
async function poll() {
  try {
    const st = await api.state();
    if (st.projects && (st.active_project !== S.activeProject || st.default_save_dir !== S.defaultSaveDir ||
        JSON.stringify(st.projects) !== JSON.stringify(S.projects))) {
      applyProjectsState(st);
    }
    if (st.recording) {
      const startedElsewhere = !S.recording || S.recording.id !== st.recording.id;
      S.recording = st.recording;
      if (startedElsewhere) {
        recNotesLoaded = null;
        recNotesDirty = false;
        $("#recGroup").classList.add("hidden");
        $("#recLive").classList.remove("hidden");
        await loadList();
        await select(st.recording.id);
      } else {
        updateRecUI();
        if (S.selected === st.recording.id && !recNotesDirty && document.activeElement !== $("#recNotes") &&
            typeof st.recording.user_notes === "string" && $("#recNotes").value !== st.recording.user_notes) {
          $("#recNotes").value = st.recording.user_notes;
        }
      }
    } else if (S.recording && !S.stopping) {
      await recordingEnded(S.recording.id);
    }
    if (st.meter) { setMeter("#homeMicMeter", st.meter.mic); setMeter("#homeSysMeter", st.meter.system); }
    if (++tick % 4 === 0) {
      const before = JSON.stringify(S.meetings.map((m) => [m.id, m.status, m.progress, m.title, m.review_count, m.project_label]));
      S.meetings = await api.list_meetings(S.query, S.projectFilter);
      const after = JSON.stringify(S.meetings.map((m) => [m.id, m.status, m.progress, m.title, m.review_count, m.project_label]));
      if (before !== after) {
        renderList();
        if (!$("#home").classList.contains("hidden")) renderHomeRecent();
        const cur = S.meetings.find((m) => m.id === S.selected);
        if (cur && S.data && !(S.recording && S.recording.id === cur.id) &&
            (cur.status !== S.data.meeting.status || cur.progress !== S.data.meeting.progress || cur.title !== S.data.meeting.title)) {
          const wasBusy = BUSY.includes(S.data.meeting.status);
          S.data = await api.get_meeting(S.selected);
          if (wasBusy && S.data.meeting.status === "done" && S.data.notes && S.tab === "transcript" && !audio.currentTime) S.tab = "summary";
          if (document.activeElement?.closest?.("#content") && view() !== "transcript") renderMeta();
          else renderDetail(false);
          syncPlayer();
        }
      }
    }
  } finally {
    setTimeout(poll, 500);
  }
}
async function refresh() {
  await loadList();
  if (S.selected) await select(S.selected, true);
}

// ---------- 垃圾桶 ----------
async function updateTrashLabel() {
  const items = await api.trash();
  $("#trashLabel").textContent = `垃圾桶 (${items.length})`;
}
$("#trashBtn").addEventListener("click", async () => {
  const items = await api.trash();
  openModal(`<h3>垃圾桶</h3>
    ${items.length ? `<ul class="trash-list">${items.map((m) => `<li><span>${esc(m.title)}<br><small class="muted">${m.date}</small></span>
      <button class="btn" data-restore="${m.id}">還原</button></li>`).join("")}</ul>` : `<p class="muted">垃圾桶是空的</p>`}
    <div class="actions">${items.length ? `<button class="btn" id="emptyTrash" style="color:var(--danger)">清空垃圾桶</button>` : ""}<button class="btn primary" data-close>關閉</button></div>`);
  $("#modalBox").onclick = async (e) => {
    const r = e.target.closest("[data-restore]");
    if (r) { await call("restore_meeting", r.dataset.restore); closeModal(); await loadList(); updateTrashLabel(); select(r.dataset.restore); }
    if (e.target.id === "emptyTrash" && await confirmBox("清空垃圾桶？", "裡面的會議會永久刪除，無法復原。")) {
      await call("empty_trash"); updateTrashLabel();
    }
  };
});

// ---------- 頁面切換 ----------
function showView(name) {
  for (const [id, v] of [["#home", "home"], ["#settingsView", "settings"], ["#detail", "detail"]])
    $(id).classList.toggle("hidden", v !== name);
  $("#settingsBtn").classList.toggle("active", name === "settings");
  $("#homeBtn").classList.toggle("active", name === "home");
  if (name !== "home") { api.stop_meter(); clearInterval(S.thumbTimer); }
  if (name !== "detail") {
    S.selected = null; S.data = null;
    if (!audio.paused) audio.pause();
    renderList();
  }
}

// ---------- 首頁 ----------
async function showHome() {
  showView("home");
  renderHomeMode();
  $("#homeScreen").checked = S.recScreen;
  $("#homeSource").disabled = !S.recScreen;
  for (const id of ["#homeMicMeter", "#homeSysMeter"]) if (!$(id).children.length) $(id).innerHTML = "<i></i>".repeat(24);
  api.start_meter();
  renderHomeRecent();
  await loadProjects();
  checkEnv();
  const { settings: s, screen_source_name: name } = await api.get_settings();
  S.screenSource = s.screen_source;
  $("#homeSourceName").textContent = name;
  refreshHomeThumb();
  clearInterval(S.thumbTimer);
  S.thumbTimer = setInterval(refreshHomeThumb, 3000);
}
async function refreshHomeThumb() {
  if ($("#home").classList.contains("hidden") || !S.screenSource) return;
  if (!S.recScreen) { $("#homeSourceThumb").classList.add("hidden"); return; }
  const url = await api.source_thumbnail(S.screenSource, 160);
  $("#homeSourceThumb").src = url || "";
  $("#homeSourceThumb").classList.toggle("hidden", !url);
}
function activeSavePath() {
  const proj = S.projects.find((p) => p.id === S.activeProject);
  return proj?.dir || S.defaultSaveDir || "";
}
function renderHomeProjects() {
  const sel = $("#homeProject");
  if (!sel) return;
  sel.innerHTML = `<option value="">預設資料夾</option>` +
    S.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
  sel.value = S.activeProject || "";
  const proj = S.projects.find((p) => p.id === S.activeProject);
  const dot = $("#homeProjDot");
  if (dot) dot.style.background = proj?.color || "var(--accent)";
  const dir = activeSavePath();
  $("#homeDir").textContent = dir;
  $("#homeDir").title = dir;
  $("#homeDirPick").classList.toggle("hidden", !!S.activeProject);
  $("#homeDirReset").classList.toggle("hidden", !!S.activeProject || !S.customDefaultSaveDir);
}
$("#homeProject").addEventListener("change", async (e) => {
  applyProjectsState(await call("set_active_project", e.target.value));
});
$("#homeNewProject").addEventListener("click", () => openProjectModal(null, { setActiveDefault: true }));
$("#homeManageProjects").addEventListener("click", () => showSettings("set-data"));
$("#homeDirPick").addEventListener("click", async () => {
  const dir = await call("pick_folder", S.defaultSaveDir);
  if (!dir) return;
  applyProjectsState(await call("set_default_save_dir", dir));
  toast("已更新預設儲存資料夾");
});
$("#homeDirOpen").addEventListener("click", () => { const d = activeSavePath(); if (d) api.open_path(d); });
$("#homeDirReset").addEventListener("click", async () => {
  applyProjectsState(await call("set_default_save_dir", ""));
  toast("已改回內建資料夾");
});
$("#homeSource").addEventListener("click", async () => {
  const picked = await pickSource();
  if (picked) { $("#homeSourceName").textContent = picked; refreshHomeThumb(); }
});
function renderHomeRecent() {
  const recent = S.meetings.slice(0, 5);
  $("#homeRecent").innerHTML = recent.length ? recent.map((m) => `
    <button class="recent-item" data-id="${m.id}"><span class="t">${esc(m.title)}</span>
      <span class="s">${m.date.slice(5).replace("-", "/")}${m.duration ? `・${Math.max(1, Math.round(m.duration / 60))} 分鐘` : ""}　${statusText(m)}</span></button>`).join("")
    : `<p class="muted">還沒有會議。按「開始錄音」，或匯入以前錄好的音檔、影片。</p>`;
}
function renderHomeMode() {
  for (const b of document.querySelectorAll("#homeMode button")) b.classList.toggle("active", b.dataset.mode === S.recMode);
}
$("#homeBtn").addEventListener("click", showHome);
$("#homeMode").addEventListener("click", (e) => {
  const b = e.target.closest("[data-mode]");
  if (!b) return;
  S.recMode = b.dataset.mode; localStorage.setItem("recMode", S.recMode);
  renderHomeMode();
});
$("#homeScreen").addEventListener("change", (e) => {
  S.recScreen = e.target.checked; localStorage.setItem("recScreen", S.recScreen ? "1" : "0");
  $("#homeSource").disabled = !S.recScreen;
  updateRecTooltip();
  refreshHomeThumb();
});

// ---------- 選擇錄影來源（像 OBS 一樣先看畫面再選） ----------
function pickSource() {
  return new Promise(async (resolve) => {
    const { monitors, windows } = await call("screen_sources");
    const cur = S.screenSource || { kind: "monitor", index: 0 };
    const sources = [
      ...monitors.map((m) => ({ kind: "monitor", index: m.index, name: m.name, sub: `${m.width}×${m.height}` })),
      ...windows.map((w) => ({ kind: "window", hwnd: w.hwnd, title: w.title, exe: w.exe, name: w.title,
                               sub: w.exe.replace(/\.exe$/i, "") + (w.minimized ? "・已縮到最小，請先把它打開" : "") })),
    ];
    let sel = sources.findIndex((x) => x.kind === cur.kind && (x.kind === "monitor" ? x.index === cur.index : x.exe === cur.exe && x.title === cur.title));
    if (sel < 0) sel = sources.findIndex((x) => x.kind === cur.kind && x.kind === "window" && x.exe === cur.exe);
    if (sel < 0) sel = 0;
    let tab = sources[sel].kind;
    const card = (x, i) => `<button class="pick-card ${i === sel ? "active" : ""}" data-i="${i}">
        <div class="pick-thumb"><img data-thumb="${i}" alt=""></div>
        <div class="pick-name" title="${esc(x.name)}">${esc(x.name)}</div><div class="pick-sub">${esc(x.sub)}</div></button>`;
    openModal(`<h3>選擇錄影來源</h3>
      <div class="pick-layout">
        <div class="pick-preview"><img id="pickPreview" alt=""><div class="pick-preview-name" id="pickPreviewName"></div></div>
        <div>
          <div class="tabs pick-tabs"><button data-tab="monitor">整個螢幕</button><button data-tab="window">單一視窗</button></div>
          <p class="help" id="pickHelp"></p>
          <div class="pick-grid" id="pickGrid"></div>
        </div>
      </div>
      <div class="actions"><button class="btn" id="pickCancel">取消</button><button class="btn primary" id="pickOk">使用這個來源</button></div>`, "wide");
    const renderGrid = () => {
      for (const b of document.querySelectorAll(".pick-tabs button")) b.classList.toggle("active", b.dataset.tab === tab);
      $("#pickHelp").textContent = tab === "monitor"
        ? "錄下整個螢幕的畫面，包括所有視窗與滑鼠。"
        : "只錄這個視窗，被其他視窗蓋住也照樣錄得到；視窗縮到最小時會停在最後一個畫面。";
      const list = sources.map((x, i) => ({ x, i })).filter(({ x }) => x.kind === tab);
      $("#pickGrid").innerHTML = list.map(({ x, i }) => card(x, i)).join("") || `<p class="muted">沒有可以錄的視窗</p>`;
      (async () => {
        for (const { i } of list) {
          const img = document.querySelector(`[data-thumb="${i}"]`);
          if (!img) return;
          img.src = (await api.source_thumbnail(sources[i], 240)) || "";
        }
      })();
    };
    const renderPreview = async () => {
      const x = sources[sel];
      $("#pickPreviewName").textContent = x.name;
      const url = await api.source_thumbnail(x, 720);
      if ($("#pickPreview")) $("#pickPreview").src = url || "";
    };
    renderGrid();
    renderPreview();
    S.pickerTimer = setInterval(renderPreview, 1000);
    const done = async (ok) => {
      clearInterval(S.pickerTimer);
      closeModal();
      if (!ok) return resolve(null);
      const x = sources[sel];
      const src = x.kind === "monitor" ? { kind: "monitor", index: x.index } : { kind: "window", hwnd: x.hwnd, title: x.title, exe: x.exe };
      S.screenSource = src;
      resolve(await call("set_screen_source", src));
    };
    $("#modalBox").onclick = (e) => {
      const t = e.target.closest(".pick-tabs button");
      if (t) { tab = t.dataset.tab; renderGrid(); return; }
      const c = e.target.closest(".pick-card");
      if (c) {
        sel = +c.dataset.i;
        document.querySelectorAll(".pick-card").forEach((b) => b.classList.toggle("active", b === c));
        renderPreview();
      }
      if (e.target.closest("#pickOk")) done(true);
      if (e.target.closest("#pickCancel")) done(false);
    };
    S.pickerClose = () => done(false);
  });
}
$("#homeRec").addEventListener("click", startRecording);
$("#homeImport").addEventListener("click", importFiles);
$("#homeRecent").addEventListener("click", (e) => {
  const b = e.target.closest("[data-id]");
  if (b) select(b.dataset.id);
});
$("#envCheck").addEventListener("click", (e) => {
  const b = e.target.closest("[data-goto]");
  if (b) showSettings(b.dataset.goto);
});

// ---------- 設定 ----------
$("#settingsBtn").addEventListener("click", () => showSettings());
async function showSettings(focus) {
  showView("settings");
  const { settings: s, devices, backends, version, screen_source_name: sourceName,
          default_models: defaults, claude_models: claudeModels,
          default_efforts: defaultEfforts, efforts } = await api.get_settings();
  const defaultEffort = defaultEfforts[s.llm_backend] || "";
  const effortSelect = `<select id="effortSel" ${s.llm_backend === "none" ? "disabled" : ""}>${efforts.map(([v, label]) =>
    `<option value="${v}" ${v === (s.llm_effort || "") ? "selected" : ""}>${esc(v ? label : `預設${defaultEffort ? `（目前是 ${defaultEffort}）` : ""}`)}</option>`).join("")}</select>`;
  const modelOptions = s.llm_backend === "claude" ? claudeModels : [["", "預設"]];
  const defaultName = defaults[s.llm_backend] || "";
  const isCustom = s.llm_model && !modelOptions.some(([v]) => v === s.llm_model);
  const modelSelect = `<select id="modelSel" ${s.llm_backend === "none" ? "disabled" : ""}>${modelOptions.map(([v, label]) =>
    `<option value="${v}" ${!isCustom && v === s.llm_model ? "selected" : ""}>${esc(v ? label : `預設${defaultName ? `（目前是 ${defaultName}）` : ""}`)}</option>`).join("")}
    <option value="__custom" ${isCustom ? "selected" : ""}>其他（自行輸入模型名稱）</option></select>`;
  const env = await api.check_environment();
  const opt = (list, cur, def) => `<option value="-1">${def}</option>` + list.map((d) => `<option value="${d.index}" ${d.index === cur ? "selected" : ""}>${esc(d.name)}</option>`).join("");
  const sel = (key, options, cur) => `<select data-key="${key}" data-type="${typeof cur === "number" ? "int" : "str"}">${options.map(([v, label]) =>
    `<option value="${v}" ${String(v) === String(cur) ? "selected" : ""}>${esc(label)}</option>`).join("")}</select>`;
  const text = (key, val, ph = "") => `<input type="text" data-key="${key}" value="${esc(val)}" placeholder="${esc(ph)}">`;
  const num = (key, val) => `<input type="number" min="0" data-key="${key}" data-type="int" value="${val}">`;
  const check = (key, val, label) => `<label class="switch"><input type="checkbox" data-key="${key}" data-type="bool" ${val ? "checked" : ""}><span></span>${label}</label>`;
  const status = (ok, okText, badText) => `<span class="status ${ok ? "ok" : "bad"}">${ok ? "✓ " + okText : "✗ " + badText}</span>`;

  $("#settingsBody").innerHTML = `
    <h1 class="page-title">設定</h1>
    <p class="page-sub">修改後會自動儲存。　v${esc(version)}</p>

    <section class="card" id="set-ai"><h3>AI 整理會議紀錄</h3>
      <div class="grid2">
        <div class="field"><label class="lbl">使用</label>${sel("llm_backend", [
          ["claude", `Claude Code${backends.claude ? "" : "（未安裝）"}`],
          ["codex", `Codex${backends.codex ? "" : "（未安裝）"}`],
          ["none", "不整理，只要逐字稿"]], s.llm_backend)}</div>
        <div class="field"><label class="lbl">模型</label>${modelSelect}
          <input type="text" id="modelCustom" class="${isCustom ? "" : "hidden"}" style="margin-top:8px" value="${esc(isCustom ? s.llm_model : "")}" placeholder="例如 claude-sonnet-5-5"></div>
      </div>
      <p class="help">使用你電腦上已經登入的 CLI，只會送出逐字稿文字，不會上傳音檔。「預設」就是你平常在 ${s.llm_backend === "codex" ? "Codex" : "Claude Code"} 裡用的模型。<br>${s.llm_backend === "codex"
        ? "Codex 每次呼叫都會帶上它自己內建的指示，就算逐字稿很短也要用掉約 2.5 萬 tokens，比 Claude Code 耗額度。"
        : "實測整理一小時的會議約 2.5 萬 tokens；回答待確認題目時只送相關段落，約 8 千 tokens；按「正確」完全不用 AI。"}</p>
      <div class="grid2">
        <div class="field"><label class="lbl">推理強度（effort）</label>${effortSelect}</div>
      </div>
      <p class="help">越高想得越仔細，但比較慢、用的 tokens 也比較多。<br>會議紀錄用 medium 通常就夠；常有日期、人名要推敲的話選 high。</p>
      <div class="field"><label class="lbl">詞彙表（一行一個：人名、產品名、專有名詞）</label>
        <textarea data-key="glossary" data-type="list" rows="4" placeholder="例如：&#10;王小明&#10;Breeze ASR&#10;PayLink">${esc((s.glossary || []).join("\n"))}</textarea>
        <p class="help">轉錄時當作提示，AI 整理時也會照這裡的寫法校正。</p></div>
    </section>

    <section class="card" id="set-rec"><h3>錄音</h3>
      <div class="grid2">
        <div class="field"><label class="lbl">麥克風</label><select data-key="mic_device" data-type="int">${opt(devices.mics, s.mic_device, "系統預設")}</select></div>
        <div class="field"><label class="lbl">電腦聲音來源</label><select data-key="loopback_device" data-type="int">${opt(devices.loopbacks, s.loopback_device, "預設喇叭")}</select></div>
      </div>
    </section>

    <section class="card" id="set-screen"><h3>螢幕錄影</h3>
      <div class="grid2">
        <div class="field"><label class="lbl">要錄的畫面</label><button class="source-btn" id="setSource"><span id="setSourceName">${esc(sourceName)}</span><span class="link">變更</span></button></div>
        <div class="field"><label class="lbl">影格率</label>${sel("screen_fps", [[10, "10 fps（檔案最小）"], [15, "15 fps（建議）"], [30, "30 fps（畫面較流暢）"]], s.screen_fps)}</div>
      </div>
      <p class="help">在首頁或錄音按鈕旁的選單勾選「同時錄製螢幕」才會錄影。</p>
    </section>

    <section class="card" id="set-whisper"><h3>轉錄</h3>
      <div class="field"><label class="lbl">Faster-Whisper-XXL 位置 ${status(env.whisper, "找到了", "找不到")}</label>${text("whisper_exe", s.whisper_exe)}</div>
      <div class="grid2">
        <div class="field"><label class="lbl">模型</label>${text("whisper_model", s.whisper_model)}</div>
        <div class="field"><label class="lbl">語言（留空自動偵測）</label>${text("whisper_language", s.whisper_language)}</div>
      </div>
      <div class="field">${check("multilingual", s.multilingual, "逐段偵測語言（中英夾雜的會議建議開啟，不會漏掉英文句子）")}</div>
      <div class="grid3">
        <div class="field">${check("diarize", s.diarize, "分辨說話者")}</div>
        <div class="field"><label class="lbl">最少人數（0＝自動）</label>${num("min_speakers", s.min_speakers)}</div>
        <div class="field"><label class="lbl">最多人數（0＝自動）</label>${num("max_speakers", s.max_speakers)}</div>
      </div>
      <div class="field"><label class="lbl">OpenCC 位置（簡轉繁，選用） ${status(env.opencc, "找到了", "找不到，逐字稿會是簡體")}</label>${text("opencc_exe", s.opencc_exe)}</div>
    </section>

    <section class="card" id="set-view"><h3>顯示</h3>
      <div class="grid2">
        <div class="field"><label class="lbl">介面大小</label><select id="zoomSel">${[0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5].map((z) =>
          `<option value="${z}" ${z === S.zoom ? "selected" : ""}>${Math.round(z * 100)}%${z === 1 ? "（預設）" : ""}</option>`).join("")}</select></div>
      </div>
      <div class="grid2">
        <div class="field"><label class="lbl">字幕大小（影片的 CC 字幕）</label><select id="cueSel">${[[14, "小"], [18, "中（預設）"], [24, "大"], [30, "特大"]].map(([v, l]) =>
          `<option value="${v}" ${v === S.cueSize ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      </div>
      <div class="field">${check("float_on_minimize", s.float_on_minimize, "主視窗縮到最小時自動顯示懸浮球")}</div>
      <div class="field">${check("float_exclude_capture", s.float_exclude_capture, "錄影與分享螢幕時隱藏懸浮球（只有你自己看得到）")}</div>
      <p class="help">開會切全螢幕或使用其他視窗時，可以點側欄或首頁的「懸浮球」縮成置頂圓點；拖曳可移動位置，點一下展開就能直接開始錄音／錄影。<br>也可以按 Ctrl＋加號／減號，或按住 Ctrl 滾動滑鼠滾輪；Ctrl＋0 還原。全螢幕時字幕會等比例放大。<br>側欄、影片分頁的右側欄、錄音時的筆記欄，都可以拖曳邊界調整大小，雙擊邊界還原。<br>有錄影的會議會多一個「影片」分頁，右側可以切換逐字稿、摘要、詳細；影片右上角可以開關字幕（C）、全螢幕（F）。</p>
    </section>

    <section class="card" id="set-data"><h3>資料與專案資料夾</h3>
      <div class="field"><label class="lbl">預設儲存資料夾（未指定專案時的存檔位置）</label>
        <div class="input-row">
          <input type="text" id="setDefaultSaveDir" value="${esc(s.default_save_dir || "")}" placeholder="${esc(s.data_dir)}\\meetings">
          <button class="btn" id="pickDefaultSaveDir">選擇</button>
          <button class="btn" id="openDefaultSaveDir">開啟</button>
          ${s.default_save_dir ? `<button class="btn" id="resetDefaultSaveDir">還原</button>` : ""}
        </div>
        <p class="help">設好之後每次錄音、匯入都會預設存到這裡，不用每次重選。</p></div>

      <div class="field"><label class="lbl">專案資料夾（依專案分類存檔）</label>
        <div class="project-list" id="setProjectList">${(s.projects || []).length
          ? (s.projects || []).map((p) => `
            <div class="project-item" data-pid="${esc(p.id)}">
              <div class="project-item-info">
                <div class="project-item-name"><span class="proj-dot" style="background:${esc(p.color || "#6db2a1")}"></span>${esc(p.name)}</div>
                <div class="project-item-dir" title="${esc(p.dir)}">${esc(p.dir)}</div>
              </div>
              <button class="link" data-pact="open">開啟</button>
              <button class="link" data-pact="edit">編輯</button>
              <button class="link" style="color:var(--danger)" data-pact="del">刪除</button>
            </div>`).join("")
          : `<p class="muted" style="margin:4px 0 8px">還沒有建立專案。新增後就能在首頁與懸浮球一鍵切換存檔位置，側欄也可以依專案篩選。</p>`}
        </div>
        <button class="btn" id="setAddProject">＋ 新增專案</button>
      </div>

      <div class="field"><label class="lbl">會記程式資料夾（垃圾桶與內建預設位置）</label>
        <div class="input-row">${text("data_dir", s.data_dir)}<button class="btn" id="pickDataDir">選擇</button><button class="btn" id="openDataDir">開啟</button></div>
        <p class="help">每場會議一個資料夾，名稱是「日期 時間 標題」。</p></div>
      <div class="field">${check("check_updates", s.check_updates, "開啟時檢查 GitHub 上有沒有新版本")}</div>
    </section>`;

  // 左邊目錄、右邊一次只顯示一個區塊
  const body = $("#settingsBody");
  const cards = [...body.querySelectorAll(".card")];
  const layout = document.createElement("div");
  layout.className = "settings-layout";
  layout.innerHTML = `<nav class="settings-nav">${cards.map((c) =>
    `<button data-sec="${c.id}">${esc(c.querySelector("h3").textContent)}</button>`).join("")}</nav><div class="settings-panes"></div>`;
  cards.forEach((c) => layout.querySelector(".settings-panes").appendChild(c));
  body.appendChild(layout);
  showSettingsSection(focus || S.settingsSec);
  layout.querySelector(".settings-nav").onclick = (e) => {
    const b = e.target.closest("[data-sec]");
    if (b) showSettingsSection(b.dataset.sec);
  };
  $("#openDataDir").onclick = () => api.open_data_dir();
  $("#pickDataDir").onclick = async () => {
    const dir = await call("pick_folder", s.data_dir);
    if (!dir) return;
    await call("save_settings", { data_dir: dir });
    await loadProjects();
    await loadList();
    updateTrashLabel();
    showSettings("set-data");
  };
  $("#setDefaultSaveDir").onchange = async (e) => {
    applyProjectsState(await call("set_default_save_dir", e.target.value.trim()));
    toast("已儲存", 1200);
    showSettings("set-data");
  };
  $("#pickDefaultSaveDir").onclick = async () => {
    const dir = await call("pick_folder", s.default_save_dir || S.defaultSaveDir);
    if (!dir) return;
    applyProjectsState(await call("set_default_save_dir", dir));
    toast("已更新預設儲存資料夾");
    showSettings("set-data");
  };
  $("#openDefaultSaveDir").onclick = () => api.open_path(s.default_save_dir || S.defaultSaveDir);
  if ($("#resetDefaultSaveDir")) {
    $("#resetDefaultSaveDir").onclick = async () => {
      applyProjectsState(await call("set_default_save_dir", ""));
      toast("已還原為內建資料夾");
      showSettings("set-data");
    };
  }
  $("#setAddProject").onclick = async () => {
    if (await openProjectModal(null, { setActiveDefault: false })) showSettings("set-data");
  };
  $("#setProjectList").onclick = async (e) => {
    const b = e.target.closest("[data-pact]");
    if (!b) return;
    const pid = b.closest("[data-pid]").dataset.pid;
    const proj = S.projects.find((x) => x.id === pid);
    if (!proj) return;
    if (b.dataset.pact === "open") api.open_path(proj.dir);
    else if (b.dataset.pact === "edit") {
      if (await openProjectModal(proj)) showSettings("set-data");
    } else if (b.dataset.pact === "del") {
      if (!await confirmBox(`刪除專案「${proj.name}」？`, "只會從清單移除，不會刪除硬碟上既有的會議資料夾。")) return;
      applyProjectsState(await call("delete_project", pid));
      await loadList();
      showSettings("set-data");
    }
  };
  const saveModel = async (v) => { await call("save_settings", { llm_model: v }); toast("已儲存", 1200); };
  $("#modelSel").onchange = (e) => {
    const custom = e.target.value === "__custom";
    $("#modelCustom").classList.toggle("hidden", !custom);
    if (custom) $("#modelCustom").focus(); else saveModel(e.target.value);
  };
  $("#modelCustom").onchange = (e) => saveModel(e.target.value.trim());
  $("#effortSel").onchange = async (e) => { await call("save_settings", { llm_effort: e.target.value }); toast("已儲存", 1200); };
  $("#zoomSel").onchange = (e) => applyZoom(parseFloat(e.target.value));
  $("#cueSel").onchange = (e) => { applyCueSize(parseInt(e.target.value, 10)); toast("已儲存", 1200); };
  $("#setSource").onclick = async () => {
    S.screenSource = s.screen_source;
    const name = await pickSource();
    if (name) $("#setSourceName").textContent = name;
  };
}

function showSettingsSection(id) {
  if (!$(`#${id}`)) id = "set-ai";
  S.settingsSec = id;
  localStorage.setItem("settingsSec", id);
  for (const c of document.querySelectorAll(".settings-panes .card")) c.classList.toggle("hidden", c.id !== id);
  for (const b of document.querySelectorAll(".settings-nav button")) b.classList.toggle("active", b.dataset.sec === id);
  $("#settingsView").scrollTop = 0;
}

$("#settingsBody").addEventListener("change", async (e) => {
  const el = e.target.closest("[data-key]");
  if (!el) return;
  const type = el.dataset.type || "str";
  let value = el.type === "checkbox" ? el.checked : el.value;
  if (type === "int") value = parseInt(value, 10) || 0;
  else if (type === "list") value = value.split("\n").map((x) => x.trim()).filter(Boolean);
  else if (type === "str") value = value.trim();
  await call("save_settings", { [el.dataset.key]: value });
  toast("已儲存", 1200);
  if (el.dataset.key === "llm_backend") await call("save_settings", { llm_model: "", llm_effort: "" });  // 換 AI 時改回預設
  if (["whisper_exe", "opencc_exe", "llm_backend"].includes(el.dataset.key)) {
    const y = $("#settingsView").scrollTop;
    await showSettings();
    $("#settingsView").scrollTop = y;
  }
  if (el.dataset.key === "data_dir") { await loadList(); updateTrashLabel(); }
});

// ---------- 對話框 ----------
function openModal(html, size = "") {
  $("#modalBox").className = `modal-box ${size}`;
  $("#modalBox").innerHTML = html;
  $("#modalBox").onclick = null;
  $("#modal").classList.remove("hidden");
  $("#modalBox").querySelector("input,textarea,select")?.focus();
}
function closeModal() {
  $("#modal").classList.add("hidden");
  clearInterval(S.pickerTimer);
}
$("#modal").addEventListener("click", (e) => {
  if (e.target.id === "modal" || e.target.closest("[data-close]")) {
    const pending = S.pickerClose;
    S.pickerClose = null;
    if (pending) pending(); else closeModal();
  }
});
function promptText(title, value = "", help = "") {
  return new Promise((resolve) => {
    openModal(`<h3>${esc(title)}</h3><input type="text" id="pIn" value="${esc(value)}">${help ? `<div class="help">${esc(help)}</div>` : ""}
      <div class="actions"><button class="btn" id="pNo">取消</button><button class="btn primary" id="pOk">確定</button></div>`);
    const input = $("#pIn");
    input.select();
    const done = (v) => { closeModal(); resolve(v); };
    $("#pOk").onclick = () => done(input.value);
    $("#pNo").onclick = () => done(null);
    input.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) done(input.value); if (e.key === "Escape") done(null); };
  });
}
function confirmBox(title, text) {
  return new Promise((resolve) => {
    openModal(`<h3>${esc(title)}</h3><p style="color:var(--text-2)">${esc(text)}</p>
      <div class="actions"><button class="btn" id="cNo">取消</button><button class="btn primary" id="cOk">確定</button></div>`);
    $("#cOk").onclick = () => { closeModal(); resolve(true); };
    $("#cNo").onclick = () => { closeModal(); resolve(false); };
  });
}
function popMenu(anchor, items) {
  document.querySelector(".menu-pop")?.remove();
  const z = S.zoom;
  const vr = anchor.getBoundingClientRect();
  const r = { left: vr.left / z, right: vr.right / z, top: vr.top / z, bottom: vr.bottom / z };
  const menu = document.createElement("div");
  menu.className = "menu menu-pop";
  menu.style.left = `${r.left}px`;
  menu.style.top = `${r.bottom + 4}px`;
  items.forEach((it) => {
    if (it.sep) { menu.appendChild(document.createElement("hr")); return; }
    if (it.title) {
      const h = document.createElement("div");
      h.className = "menu-title";
      h.textContent = it.title;
      menu.appendChild(h);
      return;
    }
    const b = document.createElement("button");
    b.textContent = it.label;
    b.disabled = !!it.disabled;
    if (it.danger) b.className = "danger";
    b.onclick = () => { menu.remove(); it.fn(); };
    menu.appendChild(b);
  });
  document.body.appendChild(menu);
  const vm = menu.getBoundingClientRect();
  const mw = vm.width / z, mh = vm.height / z, W = window.innerWidth / z, H = window.innerHeight / z;
  if (r.left + mw > W - 8) menu.style.left = `${Math.max(8, r.right - mw)}px`;
  if (r.bottom + 4 + mh > H - 8) menu.style.top = `${Math.max(8, r.top - mh - 4)}px`;
  setTimeout(() => document.addEventListener("click", () => menu.remove(), { once: true }));
}

// ---------- 拖曳調整區塊大小 ----------
// get()：目前大小；set(px)：套用大小；invert：往左／上拖是變大（例如放在右邊的畫面）
function makeSplitter(handle, { axis, get, set, min, max, invert = false, key }) {
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const ax = typeof axis === "function" ? axis() : axis;
    const inv = typeof invert === "function" ? invert() : invert;
    const start = ax === "x" ? e.clientX : e.clientY;
    const startSize = get();
    handle.classList.add("dragging");
    document.body.classList.add("resizing", ax === "x" ? "col" : "row");
    const move = (ev) => {
      const delta = ((ax === "x" ? ev.clientX : ev.clientY) - start) / S.zoom;
      const size = Math.round(Math.min(max(), Math.max(min, startSize + (inv ? -delta : delta))));
      set(size);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.classList.remove("dragging");
      document.body.classList.remove("resizing", "col", "row");
      localStorage.setItem(key(), String(get()));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up, { once: true });
  });
  // 雙擊分隔線：還原預設大小
  handle.addEventListener("dblclick", () => { localStorage.removeItem(key()); set(null); });
}
const px = (el, prop) => parseFloat(getComputedStyle(el)[prop]);
const innerW = () => window.innerWidth / S.zoom, innerH = () => window.innerHeight / S.zoom;

makeSplitter($("#sideSplit"), {
  axis: "x", min: 200, max: () => Math.min(520, innerW() - 600), key: () => "size.side",
  get: () => px($("#sidebar"), "width"), set: (v) => { $("#sidebar").style.width = v == null ? "" : `${v}px`; },
});
makeSplitter($("#recSplit"), {
  axis: "x", min: 260, max: () => innerW() - px($("#sidebar"), "width") - 300, invert: true, key: () => "size.recNotes",
  get: () => px($(".rec-right"), "width"), set: (v) => { $(".rec-right").style.width = v == null ? "" : `${v}px`; },
});
// 影片分頁：影片在左、右側欄（逐字稿／摘要／詳細）可以拖曳調整寬度
makeSplitter($("#videoSplit"), {
  axis: "x", min: 300, max: () => $("#mediaSplit").clientWidth - 320, invert: true, key: () => "size.videoSidebar",
  get: () => px($("#contentWrap"), "width"), set: (v) => { $("#contentWrap").style.width = v == null ? "" : `${v}px`; },
});

function restoreSizes() {
  const side = localStorage.getItem("size.side");
  if (side) $("#sidebar").style.width = `${side}px`;
  const rec = localStorage.getItem("size.recNotes");
  if (rec) $(".rec-right").style.width = `${rec}px`;
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else $("#videoPane").requestFullscreen?.();
}
$("#vFull").addEventListener("click", toggleFullscreen);

// ---------- CC 字幕（用逐字稿產生，影片播放時可以開關） ----------
function setupSubtitles() {
  audio.querySelectorAll("track").forEach((t) => t.remove());
  const can = !!(S.data?.video && S.data.transcript?.length);
  $("#vCC").classList.toggle("hidden", !can);
  if (!can) return;
  const track = document.createElement("track");
  track.kind = "subtitles";
  track.label = "逐字稿";
  track.srclang = "zh-Hant";
  // 改過逐字稿或說話者名稱後重新載入
  track.src = `/media/${S.selected}/subtitles.vtt?v=${Date.now()}`;
  audio.appendChild(track);
  // 瀏覽器內建的字幕不能調大小（WebView2 會照影片高度自己決定），
  // 所以字幕軌設成 hidden 只拿時間資料，字自己畫在影片上
  track.track.mode = "hidden";
  track.track.addEventListener("cuechange", renderCue);
  applyCC();
}
function renderCue() {
  const t = audio.textTracks[0];
  const text = t?.activeCues ? [...t.activeCues].map((c) => c.text).join("\n") : "";
  const el = $("#ccText");
  el.textContent = text;
  el.classList.toggle("hidden", !S.showCC || !text);
}
function applyCC() {
  for (const t of audio.textTracks) t.mode = "hidden";
  renderCue();
  $("#ccBtn").classList.toggle("on", S.showCC);
  $("#vCC").classList.toggle("on", S.showCC);
}
function applyCueSize(px) {
  S.cueSize = px;
  localStorage.setItem("cueSize", String(px));
  document.documentElement.style.setProperty("--cue-size", `${px}px`);
}
function toggleCC() {
  S.showCC = !S.showCC;
  localStorage.setItem("showCC", S.showCC ? "1" : "0");
  applyCC();
  toast(S.showCC ? "字幕開啟" : "字幕關閉", 1000);
}
$("#ccBtn").addEventListener("click", toggleCC);
$("#vCC").addEventListener("click", toggleCC);
audio.addEventListener("dblclick", toggleFullscreen);
audio.addEventListener("click", () => (audio.paused ? audio.play() : audio.pause()));

// ---------- 介面大小（Ctrl ＋／－／0、Ctrl＋滾輪） ----------
function applyZoom(z, announce = false) {
  S.zoom = Math.round(Math.min(1.6, Math.max(0.7, z)) * 100) / 100;
  document.body.style.zoom = S.zoom;
  localStorage.setItem("zoom", String(S.zoom));
  if (announce) toast(`介面大小 ${Math.round(S.zoom * 100)}%`, 1200);
  const sel = $("#zoomSel");
  if (sel) sel.value = String(S.zoom);
}
document.addEventListener("wheel", (e) => {
  if (IS_MINI || !e.ctrlKey) return;
  e.preventDefault();
  applyZoom(S.zoom + (e.deltaY < 0 ? 0.1 : -0.1), true);
}, { passive: false });

// ---------- 快捷鍵 ----------
document.addEventListener("keydown", (e) => {
  if (IS_MINI) return;
  if (e.ctrlKey && !e.shiftKey && (e.key === "=" || e.key === "+")) { e.preventDefault(); applyZoom(S.zoom + 0.1, true); return; }
  if (e.ctrlKey && !e.shiftKey && e.key === "-") { e.preventDefault(); applyZoom(S.zoom - 0.1, true); return; }
  if (e.ctrlKey && !e.shiftKey && e.key === "0") { e.preventDefault(); applyZoom(1, true); return; }
  if (e.key.toLowerCase() === "f" && !e.ctrlKey && !e.target.closest("input,textarea,[contenteditable=true],select") && S.data?.video && !S.recording) {
    e.preventDefault(); toggleFullscreen(); return;
  }
  if (e.key.toLowerCase() === "c" && !e.ctrlKey && !e.target.closest("input,textarea,[contenteditable=true],select") && S.data?.video && !S.recording) {
    e.preventDefault(); toggleCC(); return;
  }
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "r") { e.preventDefault(); S.recording ? stopRecording() : startRecording(); }
  else if (e.ctrlKey && e.key.toLowerCase() === "b" && S.recording) { e.preventDefault(); addMark(); }
  else if (e.key === "Escape") { if (S.pickerClose) { const f = S.pickerClose; S.pickerClose = null; f(); } else closeModal(); }
  else if (e.code === "Space" && !e.target.closest("input,textarea,[contenteditable=true],select,button") && hasMedia() && !S.recording) {
    e.preventDefault(); audio.paused ? audio.play() : audio.pause();
  }
});

// ---------- 懸浮球與控制卡片 ----------
const MINI_CARD_W = 300;

function bindMiniDrag(el, { onClick = null, allowButtons = false, onDrop = null } = {}) {
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (!allowButtons && e.target.closest("button,input,select,label")) return;
    const pid = e.pointerId;
    const sx = e.screenX, sy = e.screenY;
    let dragging = false;
    let pending = false;
    let beginPromise = null;
    let movePromise = null;
    el.setPointerCapture(pid);

    const onMove = (ev) => {
      if (!dragging) {
        if (Math.hypot(ev.screenX - sx, ev.screenY - sy) < 5) return;
        dragging = true;
        document.body.classList.add("mini-dragging");
        beginPromise = api.mini_drag_begin();
      }
      if (pending) return;
      pending = true;
      requestAnimationFrame(async () => {
        try {
          if (beginPromise) await beginPromise;
          if (dragging) {
            movePromise = api.mini_drag_move();
            await movePromise;
          }
        } finally {
          pending = false;
        }
      });
    };
    const finish = async () => {
      const wasDrag = dragging;
      dragging = false;
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onCancel);
      if (el.hasPointerCapture(pid)) el.releasePointerCapture(pid);
      if (wasDrag) {
        try {
          if (beginPromise) await beginPromise;
          if (movePromise) await movePromise;
          await api.mini_drag_move();  // 停在放開滑鼠的位置
          await api.mini_drag_end();
        } finally {
          document.body.classList.remove("mini-dragging");
        }
        if (onDrop) onDrop();
      }
      return wasDrag;
    };
    const onUp = async () => {
      const wasDrag = await finish();
      if (!wasDrag && onClick) onClick();
    };
    const onCancel = () => { finish(); };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onCancel);
  });
}

async function initMini() {
  document.body.style.zoom = 1;
  document.body.classList.add("mini-mode");
  $("#app").classList.add("hidden");
  const root = $("#mini");
  root.classList.remove("hidden");
  for (const id of ["#miniIdleMic", "#miniIdleSys", "#miniRecMic", "#miniRecSys"]) $(id).innerHTML = "<i></i>".repeat(12);

  let expanded = new URLSearchParams(location.search).get("collapsed") !== "1";
  let anchor = "right", vAnchor = "top";
  let busy = false, starting = false, toggling = false, fitting = false;
  let pick = null;  // null｜"screen"｜"project"：卡片內正在選哪一項
  let screenSource = null, screenName = "";
  let recId = null;
  let msgTimer = null, blurTimer = null;
  // 每次在這裡展開／縮回都加一：在那之前送出的 state() 回應不能把展開狀態蓋回去
  let viewSeq = 0;
  // 調整視窗大小的呼叫一個接一個送，展開、縮回、配合內容調高度不會互相打架
  let sizeQueue = Promise.resolve();

  const shortSource = (name) => String(name || "").split("　")[0] || "主螢幕";
  const syncPrefs = () => {
    S.recMode = localStorage.getItem("recMode") || "both";
    S.recScreen = localStorage.getItem("recScreen") === "1";
  };
  window.addEventListener("storage", () => { syncPrefs(); render(); });

  const msg = (text, err = false, ms = 2400) => {
    const el = $("#miniMsg");
    el.textContent = text;
    el.classList.toggle("err", err);
    el.classList.remove("hidden");
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => el.classList.add("hidden"), ms);
  };

  // ---- 視窗大小跟著卡片內容走 ----
  const measure = () => {
    const card = $("#miniCard");
    const hidden = card.classList.contains("hidden");
    if (hidden) { card.style.visibility = "hidden"; card.style.position = "absolute"; card.classList.remove("hidden"); }
    const h = Math.ceil(card.getBoundingClientRect().height);
    if (hidden) { card.classList.add("hidden"); card.style.visibility = ""; card.style.position = ""; }
    return h;
  };
  const resizeTo = (exp, h = 0) => {
    const run = sizeQueue.then(() => api.set_mini_expanded(exp, MINI_CARD_W, h)).then((res) => {
      if (res) {
        anchor = res.anchor || anchor;
        vAnchor = res.v_anchor || vAnchor;
      }
      return res;
    });
    sizeQueue = run.catch(() => {});
    return run;
  };
  // 跟視窗目前的實際大小比，不記快取：別處改了視窗大小或上次沒調成，下一輪都會補正
  const fit = async () => {
    if (!expanded || fitting || toggling) return;
    const h = measure();
    if (Math.abs(h - window.innerHeight) <= 1 && Math.abs(MINI_CARD_W - window.innerWidth) <= 1) return;
    fitting = true;
    try {
      await resizeTo(true, h);
    } catch {
      // 下一次畫面更新會再試
    } finally {
      fitting = false;
    }
  };

  // ---- 畫面 ----
  const renderIdle = () => {
    for (const b of document.querySelectorAll("#miniModeSeg button")) b.classList.toggle("active", b.dataset.mode === S.recMode);
    $("#miniScreenChk").checked = S.recScreen;
    $("#miniScreenRow").classList.toggle("off", !S.recScreen);
    $("#miniSrcName").textContent = S.recScreen ? shortSource(screenName) : "不錄";
    $("#miniSrcBtn").title = S.recScreen ? `錄影畫面：${screenName || "主螢幕"}（按一下換）` : "按一下開始同時錄製螢幕";
    $("#miniStartLabel").textContent = S.recScreen ? "開始錄影" : "開始錄音";
    $("#miniStartRec").title = `${S.recScreen ? "錄音並錄製螢幕" : "開始錄音"}（Ctrl+Shift+R）`;
    const proj = S.projects.find((p) => p.id === S.activeProject);
    $("#miniProjName").textContent = proj?.name || "預設資料夾";
    $("#miniProjDot").style.background = proj?.color || "var(--text-3)";
    $("#miniProjBtn").title = `存到：${proj?.dir || S.defaultSaveDir || ""}（按一下換專案）`;
    for (const el of document.querySelectorAll("#miniIdle .mini-level"))
      el.classList.toggle("gone", S.recMode !== "both" && el.dataset.kind !== S.recMode);
  };
  const renderRec = (r) => {
    const t = fmt(r.elapsed);
    $("#miniTimer").textContent = t;
    $("#miniDotTime").textContent = t;
    $("#miniState").textContent = r.paused ? "已暫停" : "錄音中";
    const pb = $("#miniPauseBtn");
    if (pb.dataset.paused !== String(r.paused)) {
      pb.dataset.paused = String(r.paused);
      pb.innerHTML = r.paused ? `<span class="ico play"></span>繼續` : `<span class="ico pause"></span>暫停`;
    }
    const proj = $("#miniRecProj");
    proj.classList.toggle("hidden", !r.project_name);
    proj.lastElementChild.textContent = r.project_name || "";
    proj.firstElementChild.style.background = S.projects.find((p) => p.id === r.project)?.color || "var(--text-3)";
    proj.title = r.project_name ? `存到專案：${r.project_name}` : "";
    const scr = $("#miniRecScreen");
    const bad = r.screen && !r.screen_ok;
    scr.classList.toggle("hidden", !r.screen);
    scr.classList.toggle("bad", bad);
    scr.lastElementChild.textContent = bad ? "螢幕錄影中斷" : shortSource(r.screen_name);
    scr.title = bad ? `螢幕錄影中斷：${r.screen_name || ""}` : `同時錄製螢幕：${r.screen_name || ""}`;
    $("#miniChips").classList.toggle("hidden", !r.project_name && !r.screen);
    $("#miniMarkCount").textContent = r.bookmarks_count ? String(r.bookmarks_count) : "";
    setMeter("#miniRecMic", r.levels?.mic);
    setMeter("#miniRecSys", r.levels?.system);
    updateAudioToggles(r);
  };
  const render = () => {
    const r = S.recording;
    const isRec = !!r;
    if (isRec) pick = null;
    root.classList.toggle("is-rec", isRec);
    root.classList.toggle("paused", !!r?.paused);
    root.classList.toggle("is-busy", busy);
    root.classList.toggle("anchor-right", anchor === "right");
    root.classList.toggle("anchor-bottom", vAnchor === "bottom");
    $("#miniDot").classList.toggle("hidden", expanded);
    $("#miniCard").classList.toggle("hidden", !expanded);
    $("#miniHeadIdle").classList.toggle("hidden", isRec);
    $("#miniHeadRec").classList.toggle("hidden", !isRec);
    $("#miniBusy").classList.toggle("hidden", !busy);
    $("#miniIdle").classList.toggle("hidden", isRec || !!pick);
    $("#miniPick").classList.toggle("hidden", isRec || !pick);
    $("#miniRec").classList.toggle("hidden", !isRec);
    $("#miniDot").title = isRec
      ? `${r.paused ? "已暫停" : "錄音中"} ${fmt(r.elapsed)}｜點一下打開控制，拖曳可移動`
      : busy ? "背景轉錄中｜點一下開始新的錄音，拖曳可移動" : "點一下開始錄音，拖曳可移動";
    if (isRec) renderRec(r); else renderIdle();
    if (expanded) requestAnimationFrame(fit);
  };

  // ---- 展開／縮回 ----
  const expand = async () => {
    if (expanded || toggling) return;
    toggling = true;
    viewSeq++;
    try {
      render();
      const res = await resizeTo(true, measure());
      expanded = !!(res?.expanded ?? true);
    } finally {
      toggling = false;
      viewSeq++;
    }
    render();
    window.focus();
  };
  const collapse = async () => {
    if (!expanded || toggling) return;
    toggling = true;
    viewSeq++;
    expanded = false;
    pick = null;
    render();  // 先換成圓點再縮視窗，縮的那一下不會看到被裁掉的卡片
    try {
      await resizeTo(false);
    } finally {
      toggling = false;
      viewSeq++;
    }
    render();
  };
  // 點到其他視窗（回到會議）就自動縮回圓點；當下正在拖曳或開始錄音的話，做完再檢查一次
  const autoCollapse = () => {
    if (expanded && !starting && !toggling && !document.hasFocus() && !document.body.classList.contains("mini-dragging")) collapse();
  };
  window.addEventListener("blur", () => {
    clearTimeout(blurTimer);
    blurTimer = setTimeout(autoCollapse, 150);
  });
  window.addEventListener("focus", () => clearTimeout(blurTimer));

  // ---- 卡片內的選單 ----
  const option = (i, title, sub, active, color) => `<button class="mini-opt ${active ? "active" : ""}" data-i="${i}">
      ${color ? `<span class="proj-dot" style="background:${esc(color)}"></span>` : ""}
      <span class="mini-opt-main"><span class="mini-opt-title" title="${esc(title)}">${esc(title)}</span>${sub ? `<span class="mini-opt-sub" title="${esc(sub)}">${esc(sub)}</span>` : ""}</span>
      <span class="ico check"></span></button>`;
  let pickItems = [];
  const openPick = async (kind) => {
    pick = kind;
    const list = $("#miniPickList");
    $("#miniPickTitle").textContent = kind === "screen" ? "要錄哪個畫面" : "存到哪個專案";
    if (kind === "project") {
      pickItems = [{ id: "", name: "預設資料夾", sub: S.defaultSaveDir, color: "var(--text-3)" },
        ...S.projects.map((p) => ({ id: p.id, name: p.name, sub: p.dir, color: p.color || "var(--accent)" }))];
      list.innerHTML = pickItems.map((x, i) => option(i, x.name, x.sub, x.id === (S.activeProject || ""), x.color)).join("")
        + (S.projects.length ? "" : `<div class="mini-pick-empty">還沒有專案。可以在主視窗首頁按「新增專案」，之後就能在這裡直接切換。</div>`);
      render();
      return;
    }
    list.innerHTML = `<div class="mini-pick-empty">讀取螢幕與視窗…</div>`;
    render();
    const { monitors, windows } = await api.screen_sources();
    if (pick !== "screen") return;
    const cur = screenSource || { kind: "monitor", index: 0 };
    pickItems = [
      ...monitors.map((m) => ({ src: { kind: "monitor", index: m.index }, title: shortSource(m.name), sub: `${m.width}×${m.height}`,
                                active: cur.kind === "monitor" && cur.index === m.index })),
      ...windows.map((w) => ({ src: { kind: "window", hwnd: w.hwnd, title: w.title, exe: w.exe }, title: w.title,
                               sub: w.exe.replace(/\.exe$/i, "") + (w.minimized ? "・已縮到最小" : ""), active: false })),
    ];
    // 同程式、同標題的視窗可能有好幾個：先比視窗代碼，找不到（例如重開過）才比程式與標題
    if (cur.kind === "window") {
      const wins = pickItems.slice(monitors.length);
      const hit = wins.find((x) => cur.hwnd && x.src.hwnd === cur.hwnd)
        || wins.find((x) => x.src.exe === cur.exe && x.src.title === cur.title);
      if (hit) hit.active = true;
    }
    const nMon = monitors.length;
    list.innerHTML = `<div class="mini-pick-sec">整個螢幕</div>`
      + pickItems.slice(0, nMon).map((x, i) => option(i, x.title, x.sub, x.active)).join("")
      + `<div class="mini-pick-sec">單一視窗</div>`
      + (pickItems.slice(nMon).map((x, i) => option(i + nMon, x.title, x.sub, x.active)).join("")
         || `<div class="mini-pick-empty">沒有可以錄的視窗</div>`);
    render();
  };
  const closePick = () => { pick = null; render(); };
  $("#miniPickBack").onclick = closePick;
  $("#miniPickList").onclick = async (e) => {
    const b = e.target.closest("[data-i]");
    if (!b) return;
    const x = pickItems[+b.dataset.i];
    if (pick === "project") {
      const res = await api.set_active_project(x.id);
      S.projects = res.projects || [];
      S.activeProject = res.active_project || "";
      S.defaultSaveDir = res.default_save_dir || "";
    } else {
      screenName = await api.set_screen_source(x.src);
      screenSource = x.src;
    }
    closePick();
  };

  // ---- 錄音 ----
  const start = async () => {
    if (S.recording || starting) return;
    syncPrefs();
    starting = true;
    $("#miniStartRec").disabled = true;
    try {
      await api.start_recording(S.recMode, S.recScreen, "", S.activeProject);
      await tick();
    } catch (e) {
      msg(e?.message || String(e), true, 4000);
      if (expanded) api.start_meter();  // 開始錄音時會先停掉音量條，沒錄成要接回來
    } finally {
      starting = false;
      $("#miniStartRec").disabled = false;
    }
    autoCollapse();
  };
  // 輸入框裡的重點存進這場會議；存成功才清掉，沒存到就留著
  const saveNote = async () => {
    const input = $("#miniNoteIn");
    const text = input.value.trim();
    if (!text) return true;
    try {
      if (!(await api.append_recording_note(text))) return false;
      if (input.value.trim() === text) input.value = "";
      return true;
    } catch {
      return false;
    }
  };
  const stop = async () => {
    if (!S.recording) return;
    const pending = $("#miniNoteIn").value.trim();
    const noteSaved = await saveNote();
    await api.stop_recording(true);
    await tick();
    if (!noteSaved) msg(`這行重點沒存到，請到主視窗補上：${pending}`, true, 8000);
    else if (expanded) msg("已停止，正在背景轉錄", false, 2200);
  };

  const tick = async () => {
    const seq = viewSeq;
    const st = await api.state();
    busy = !!st.job;
    if (st.screen_source_name) screenName = st.screen_source_name;
    if (st.screen_source) screenSource = st.screen_source;
    if (st.projects) {
      S.projects = st.projects;
      S.activeProject = st.active_project || "";
      S.defaultSaveDir = st.default_save_dir || "";
    }
    if (!toggling && seq === viewSeq) {
      if (typeof st.mini_expanded === "boolean") expanded = st.mini_expanded;
      anchor = st.mini_anchor || anchor;
      vAnchor = st.mini_v_anchor || vAnchor;
    }
    S.recording = st.recording;
    // 換了一場會議（或錄完了），上一場沒送出的重點不能帶過去
    const rid = st.recording?.id || null;
    if (rid !== recId) {
      recId = rid;
      $("#miniNoteIn").value = "";
    }
    if (!S.recording && st.meter) {
      setMeter("#miniIdleMic", st.meter.mic);
      setMeter("#miniIdleSys", st.meter.system);
    }
    render();
  };

  bindMiniDrag($("#miniDot"), { allowButtons: true, onClick: expand });
  bindMiniDrag($("#miniHead"), { onDrop: autoCollapse });

  $("#miniModeSeg").onclick = (e) => {
    const b = e.target.closest("[data-mode]");
    if (!b) return;
    S.recMode = b.dataset.mode;
    localStorage.setItem("recMode", S.recMode);
    render();
  };
  const setScreen = (on) => {
    S.recScreen = on;
    localStorage.setItem("recScreen", on ? "1" : "0");
    render();
  };
  $("#miniScreenChk").onchange = (e) => setScreen(e.target.checked);
  $("#miniSrcBtn").onclick = () => (S.recScreen ? openPick("screen") : setScreen(true));
  $("#miniProjBtn").onclick = () => openPick("project");
  $("#miniStartRec").onclick = start;
  $("#miniPauseBtn").onclick = async () => {
    await api[S.recording?.paused ? "resume_recording" : "pause_recording"]();
    tick();
  };
  $("#miniMark").onclick = async () => {
    await api.add_bookmark("");
    const b = $("#miniMark");
    b.classList.add("flash");
    setTimeout(() => b.classList.remove("flash"), 600);
    tick();
  };
  $("#miniNoteIn").addEventListener("keydown", async (e) => {
    if (e.key !== "Enter" || e.isComposing || !S.recording || !e.target.value.trim()) return;
    e.preventDefault();
    if (await saveNote()) msg("已記下，存在這場會議的筆記裡", false, 1600);
    else msg("沒存到：錄音可能已經停止", true, 3000);
  });
  $("#miniStop").onclick = stop;
  $("#miniOpenMain").onclick = () => api.close_mini(true);
  $("#miniCollapse").onclick = collapse;

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && expanded) {
      e.preventDefault();
      if (pick) closePick(); else collapse();
    } else if ((e.key === "Enter" || e.key === " ") && !expanded && document.activeElement === $("#miniDot")) {
      e.preventDefault();
      expand();
    } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "r") {
      e.preventDefault();
      if (S.recording) stop(); else start();
    } else if (e.ctrlKey && e.key.toLowerCase() === "b" && S.recording) {
      e.preventDefault();
      $("#miniMark").click();
    }
  });

  render();
  const loop = async () => {
    try { await tick(); } finally { setTimeout(loop, 500); }
  };
  await loop();
}

async function checkUpdate() {
  const u = await api.check_update();
  if (!u) return;
  const b = $("#updateBanner");
  b.innerHTML = `<strong>有新版本 v${esc(u.version)}</strong><span>按這裡下載</span>`;
  b.classList.remove("hidden");
  b.onclick = () => api.open_url(u.url);
}

// ---------- 啟動 ----------
async function init() {
  api = window.pywebview.api;
  if (new URLSearchParams(location.search).has("mini")) return initMini();
  document.body.style.zoom = S.zoom;
  document.documentElement.style.setProperty("--cue-size", `${S.cueSize}px`);
  restoreSizes();
  if (new URLSearchParams(location.search).has("dev")) {
    $("#miniBtn").classList.add("hidden");
    $("#floatBtn").classList.add("hidden");
    $("#homeFloat").classList.add("hidden");
  }
  window.addEventListener("storage", (e) => {
    if (e.key === "recMode") { S.recMode = localStorage.getItem("recMode") || "both"; renderHomeMode(); }
    else if (e.key === "recScreen") {
      S.recScreen = localStorage.getItem("recScreen") === "1";
      $("#homeScreen").checked = S.recScreen;
      $("#homeSource").disabled = !S.recScreen;
      updateRecTooltip();
      refreshHomeThumb();
    }
  });
  S.templates = await api.templates();
  await loadProjects();
  const st = await api.state();
  if (st.recording) {
    S.recording = st.recording;
    $("#recGroup").classList.add("hidden");
    $("#recLive").classList.remove("hidden");
  }
  await loadList();
  updateTrashLabel();
  // 網址參數（開發與截圖用）：?m=<會議 id>&tab=summary 或 ?view=settings
  const q = new URLSearchParams(location.search);
  if (S.recording) await select(S.recording.id);
  else if (q.get("view") === "settings") await showSettings();
  else if (q.get("m")) { S.tab = q.get("tab") || "summary"; await select(q.get("m"), true); }
  else await showHome();
  poll();
  checkUpdate();
}
// 開發模式（python main.py --dev）：在一般瀏覽器開啟時，透過 HTTP 呼叫同一組 API
function httpApi() {
  return new Proxy({}, { get: (_, name) => async (...args) => {
    const r = await fetch(`/api/${name}`, { method: "POST", body: JSON.stringify(args) });
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return j.result;
  } });
}
if (window.pywebview?.api) init();
else if (new URLSearchParams(location.search).has("dev")) { window.pywebview = { api: httpApi() }; init(); }
else window.addEventListener("pywebviewready", init);
