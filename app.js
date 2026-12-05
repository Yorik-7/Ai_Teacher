import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import {
  getAuth,
  setPersistence,
  browserLocalPersistence,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  signInWithPopup,
  signOut
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  collection,
  getDocs,
  query,
  orderBy
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import {
  SYLLABUS_PAGES,
  BATCH_A_PLANNER,
  getNormalizedTrackerData,
  formatTrackerForAI,
  mergeChapterOverrides
} from "./tracker.js";
import {
  extractArtifactFromReply,
  createTimetableRecord,
  filterAndSearchTimetables,
  normalizeDayMode
} from "./timetable-utils.js";
import { generateTimetablePdf } from "./pdf-export.js";

const FIREBASE_CONFIG = {
  apiKey: "AIzaSyDjr-3V0dBoUUv4ihFMwtcBbQixzXp8pVQ",
  authDomain: "jee-cards.firebaseapp.com",
  projectId: "jee-cards",
  storageBucket: "jee-cards.firebasestorage.app",
  messagingSenderId: "631106715527",
  appId: "1:631106715527:web:1c14cee3612a95552b1d22",
  measurementId: "G-SBLMCEGJJP"
};

const STORAGE_PREFIX = "jee_2027_mentor_v6";
const VALID_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.6-flash",
  "gemini-3.8-flash",
  "gemini-3.1-flash-lite",
  "gemini-4-hydrogen",
  "gemini-4-neon"
];

const INITIAL_WELCOME_MESSAGE = {
  role: "assistant",
  text: "Your **Batch A Gandhinagar test calendar** and **77-chapter Syllabus & PYQ Tracker** are connected.\n\nState your day mode (**Free Day**, **Exam Day 2–5 PM**, or **Doubt Class Day 4–8 PM**) or report your actual output. I will audit your live tracker data, call out pending high-weightage chapters, and build a measurable **2:2:3** execution plan (Notes : Analysis : PYQs) saved directly to **My Library**."
};

const state = {
  activeTab: "coach",
  activePage: 0,
  trackerSearch: "",
  trackerStatusFilter: "all",
  librarySearch: "",
  libraryDayFilter: "All",
  previewTimetableId: null,
  attachedArtifactIds: [],
  attachFilter: "All",
  attachSearch: "", 
  libraryLoading: false,
  model: "gemini-3.5-flash-lite",
  geminiKey: "",
  user: null,
  chapterOverrides: {},
  messages: [{ ...INITIAL_WELCOME_MESSAGE }],
  messagesUpdatedAt: 0,
  library: [],
  pendingLibraryDeletes: [],
  pendingSync: false,
  syncStatus: "local", // 'local' | 'loading' | 'saving' | 'synced' | 'offline' | 'error'
  lastSyncError: "",
  lastSyncedAt: 0
};

let db = null;
let auth = null;
let pyqPersistTimer = null;
let isSending = false;
let activeHtmlFrame = null;
let activeHtmlItemId = null;
let htmlStateSyncTimer = null;

function getStorageKey(uid = null) {
  return uid ? `${STORAGE_PREFIX}_uid_${uid}` : `${STORAGE_PREFIX}_guest`;
}

function loadGlobalSettings() {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}_settings`);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (VALID_MODELS.includes(parsed.model)) state.model = parsed.model;
    if (typeof parsed.geminiKey === "string") state.geminiKey = parsed.geminiKey;
  } catch (_) {}
}

function saveGlobalSettings() {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}_settings`, JSON.stringify({
      model: state.model,
      geminiKey: state.geminiKey
    }));
  } catch (_) {}
}

function loadLocalState(uid = null) {
  try {
    const key = getStorageKey(uid);
    // Fallback migration from legacy v6 key if guest key doesn't exist yet
    const raw = localStorage.getItem(key) || (!uid ? localStorage.getItem(STORAGE_PREFIX) : null);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (VALID_MODELS.includes(parsed.model)) state.model = parsed.model;
    if (typeof parsed.geminiKey === "string" && parsed.geminiKey) state.geminiKey = parsed.geminiKey;
    if (parsed.chapterOverrides && typeof parsed.chapterOverrides === "object") {
      state.chapterOverrides = parsed.chapterOverrides;
    }
    if (Array.isArray(parsed.messages) && parsed.messages.length > 0) {
      state.messages = parsed.messages;
    }
    if (typeof parsed.messagesUpdatedAt === "number") {
      state.messagesUpdatedAt = parsed.messagesUpdatedAt;
    }
    if (Array.isArray(parsed.library)) {
      state.library = parsed.library;
    }
    if (Array.isArray(parsed.pendingLibraryDeletes)) {
      state.pendingLibraryDeletes = parsed.pendingLibraryDeletes;
    }
    state.pendingSync = Boolean(parsed.pendingSync);
    return parsed;
  } catch (_) {
    return null;
  }
}

function saveLocalState(uid = state.user?.uid || null) {
  saveGlobalSettings();
  try {
    localStorage.setItem(getStorageKey(uid), JSON.stringify({
      model: state.model,
      chapterOverrides: state.chapterOverrides,
      messages: state.messages.slice(-40),
      messagesUpdatedAt: state.messagesUpdatedAt,
      library: state.library.slice(0, 100),
      pendingLibraryDeletes: state.pendingLibraryDeletes,
      pendingSync: state.pendingSync,
      updatedAt: Date.now()
    }));
  } catch (_) {}
}

function setSyncIndicator(status, errorMsg = "") {
  state.syncStatus = status;
  state.lastSyncError = errorMsg;

  const dot = document.getElementById("syncDot");
  const label = document.getElementById("syncLabel");
  const dotMob = document.getElementById("syncDotMobile");
  const labelMob = document.getElementById("syncLabelMobile");

  const userTag = state.user
    ? (state.user.email || state.user.displayName || state.user.uid.slice(0, 8))
    : "";

  let dotClass = "status-dot";
  let text = "Local Mode";
  let mobText = "Local";

  if (status === "loading") {
    dotClass = "status-dot saving";
    text = "Syncing...";
    mobText = "Syncing";
  } else if (status === "saving") {
    dotClass = "status-dot saving";
    text = "Saving...";
    mobText = "Saving";
  } else if (status === "synced") {
    dotClass = "status-dot online";
    text = userTag ? `Synced · ${userTag}` : "Synced";
    mobText = "Synced";
  } else if (status === "offline") {
    dotClass = "status-dot";
    text = state.pendingSync ? "Offline · Pending sync" : "Offline · Saved locally";
    mobText = "Offline";
  } else if (status === "error") {
    dotClass = "status-dot error";
    text = "Sync Error";
    mobText = "Error";
  } else {
    dotClass = "status-dot";
    text = state.user ? `Local · ${userTag}` : "Local Mode";
    mobText = "Local";
  }

  if (dot) dot.className = dotClass;
  if (label) label.textContent = text;
  if (dotMob) dotMob.className = dotClass;
  if (labelMob) labelMob.textContent = mobText;
}

async function persistState() {
  state.pendingSync = Boolean(state.user);
  saveLocalState();

  if (!db || !state.user) {
    setSyncIndicator(navigator.onLine ? "local" : "offline");
    return;
  }

  if (!navigator.onLine) {
    setSyncIndicator("offline");
    return;
  }

  setSyncIndicator("saving");
  try {
    await setDoc(doc(db, "users", state.user.uid, "jee_mentor_state", "main"), {
      model: state.model,
      chapterOverrides: state.chapterOverrides,
      messages: state.messages.slice(-40),
      messagesUpdatedAt: state.messagesUpdatedAt,
      updatedAt: Date.now()
    }, { merge: true });

    state.pendingSync = false;
    state.lastSyncedAt = Date.now();
    saveLocalState();
    setSyncIndicator("synced");
  } catch (err) {
    console.warn("Firestore sync deferred:", err);
    setSyncIndicator(navigator.onLine ? "error" : "offline", err.message);
  }
}

async function syncTimetableToCloud(record) {
  if (!db || !state.user || !navigator.onLine) return false;
  try {
    await setDoc(doc(db, "users", state.user.uid, "timetables", record.id), {
      ...record,
      syncedToCloud: true
    });
    record.syncedToCloud = true;
    saveLocalState();
    return true;
  } catch (err) {
    console.warn("Timetable cloud save deferred:", err);
    return false;
  }
}

async function deleteTimetableFromCloud(id) {
  if (!db || !state.user || !navigator.onLine) {
    if (state.user && !state.pendingLibraryDeletes.includes(id)) {
      state.pendingLibraryDeletes.push(id);
      saveLocalState();
    }
    return false;
  }
  try {
    await deleteDoc(doc(db, "users", state.user.uid, "timetables", id));
    state.pendingLibraryDeletes = state.pendingLibraryDeletes.filter(x => x !== id);
    saveLocalState();
    return true;
  } catch (err) {
    console.warn("Timetable cloud delete deferred:", err);
    if (!state.pendingLibraryDeletes.includes(id)) {
      state.pendingLibraryDeletes.push(id);
      saveLocalState();
    }
    return false;
  }
}

async function syncPendingChanges() {
  if (!db || !state.user || !navigator.onLine) return;
  setSyncIndicator("saving");
  try {
    // 1. Flush pending deletes
    for (const delId of [...state.pendingLibraryDeletes]) {
      await deleteDoc(doc(db, "users", state.user.uid, "timetables", delId));
      state.pendingLibraryDeletes = state.pendingLibraryDeletes.filter(x => x !== delId);
    }
    // 2. Flush unsynced local timetables
    for (const item of state.library) {
      if (!item.syncedToCloud) {
        await setDoc(doc(db, "users", state.user.uid, "timetables", item.id), {
          ...item,
          syncedToCloud: true
        });
        item.syncedToCloud = true;
      }
    }
    // 3. Flush main state
    await persistState();
  } catch (err) {
    setSyncIndicator("error", err.message);
  }
}

function updateCountdown() {
  const target = new Date("2027-01-20T09:00:00+05:30");
  const now = new Date();
  const days = Math.max(0, Math.ceil((target - now) / (1000 * 60 * 60 * 24)));
  const el = document.getElementById("countdownTag");
  if (el) el.textContent = `${days}d to 20 Jan 2027`;
}

function updateAllStatsUI() {
  const data = getNormalizedTrackerData(state.chapterOverrides);
  const { overall } = data;
  const pct = (n) => overall.total > 0 ? Math.round((n / overall.total) * 100) : 0;

  const summaryBar = document.getElementById("progressSummaryBar");
  if (summaryBar) {
    summaryBar.textContent =
      `Live Tracker: ${overall.notesDone}/${overall.total} Notes · ${overall.fcDone}/${overall.total} Cards · ${overall.pyqDone}/${overall.total} PYQs · ${overall.fullyCompleted} Complete`;
  }

  // Sidebar mini stats
  const setText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  const setWidth = (id, w) => { const el = document.getElementById(id); if (el) el.style.width = `${w}%`; };

  setText("sideNotesStat", `${overall.notesDone}/${overall.total}`);
  setText("sideFcStat", `${overall.fcDone}/${overall.total}`);
  setText("sidePyqStat", `${overall.pyqDone}/${overall.total}`);
  setWidth("sideNotesBar", pct(overall.notesDone));
  setWidth("sideFcBar", pct(overall.fcDone));
  setWidth("sidePyqBar", pct(overall.pyqDone));

  // Tracker dashboard cards
  setText("statFullyDone", `${overall.fullyCompleted} / ${overall.total}`);
  setText("statFullyPct", `${pct(overall.fullyCompleted)}% fully completed (${overall.partiallyCompleted} partial)`);
  setText("statNotesDone", `${overall.notesDone} / ${overall.total}`);
  setText("statFcDone", `${overall.fcDone} / ${overall.total}`);
  setText("statPyqDone", `${overall.pyqDone} / ${overall.total}`);
  setWidth("statNotesBar", pct(overall.notesDone));
  setWidth("statFcBar", pct(overall.fcDone));
  setWidth("statPyqBar", pct(overall.pyqDone));

  // Library badge
  setText("libraryCountBadge", String(state.library.length));
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderLatex(expr, displayMode) {
  const clean = String(expr || "").trim();
  if (typeof window !== "undefined" && window.katex && typeof window.katex.renderToString === "function") {
    try {
      return window.katex.renderToString(clean, {
        displayMode,
        throwOnError: false,
        strict: false
      });
    } catch (_) {}
  }
  return `<code>${escapeHtml(clean)}</code>`;
}

function renderMarkdown(rawText) {
  let text = String(rawText || "").replace(/\r\n/g, "\n");
  const codeBlocks = [];
  text = text.replace(/```([\w-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code>${escapeHtml(code.trimEnd())}</code></pre>`);
    return `@@CODEBLOCK_${idx}@@`;
  });

  const mathBlocks = [];
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => {
    const idx = mathBlocks.length;
    mathBlocks.push(renderLatex(tex, true));
    return `\n@@MATHBLOCK_${idx}@@\n`;
  });
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_, tex) => {
    const idx = mathBlocks.length;
    mathBlocks.push(renderLatex(tex, true));
    return `\n@@MATHBLOCK_${idx}@@\n`;
  });

  const mathInlines = [];
  const stashInlineMath = (tex) => {
    const idx = mathInlines.length;
    mathInlines.push(renderLatex(tex, false));
    return `@@MATHINLINE_${idx}@@`;
  };
  text = text.replace(/\\\((.+?)\\\)/g, (_, tex) => stashInlineMath(tex));
  text = text.replace(/\$(?!\s)([^$\n]*?\S)\$/g, (_, tex) => stashInlineMath(tex));

  const lines = text.split("\n");
  const out = [];
  let inUl = false;
  let inOl = false;
  let tableRows = [];

  const closeLists = () => {
    if (inUl) { out.push("</ul>"); inUl = false; }
    if (inOl) { out.push("</ol>"); inOl = false; }
  };

  const flushTable = () => {
    if (tableRows.length === 0) return;
    let html = "<table><thead><tr>";
    const headers = tableRows[0];
    headers.forEach(h => { html += `<th>${formatInline(h)}</th>`; });
    html += "</tr></thead><tbody>";
    for (let i = 1; i < tableRows.length; i++) {
      if (tableRows[i].every(c => /^[-:\s]+$/.test(c))) continue;
      html += "<tr>";
      tableRows[i].forEach(c => { html += `<td>${formatInline(c)}</td>`; });
      html += "</tr>";
    }
    html += "</tbody></table>";
    out.push(html);
    tableRows = [];
  };

  function formatInline(s) {
    let h = escapeHtml(s);
    h = h.replace(/`([^`]+)`/g, "<code>$1</code>");
    h = h.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
    h = h.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    h = h.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    return h;
  }

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      closeLists();
      const cells = trimmed.slice(1, -1).split("|").map(c => c.trim());
      tableRows.push(cells);
      continue;
    } else {
      flushTable();
    }

    if (/^@@CODEBLOCK_\d+@@$/.test(trimmed) || /^@@MATHBLOCK_\d+@@$/.test(trimmed)) {
      closeLists();
      out.push(trimmed);
      continue;
    }

    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      closeLists();
      out.push('<hr class="md-hr" />');
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      closeLists();
      const lvl = Math.min(4, Math.max(2, headingMatch[1].length));
      out.push(`<h${lvl}>${formatInline(headingMatch[2])}</h${lvl}>`);
      continue;
    }

    if (trimmed.startsWith("> ")) {
      closeLists();
      out.push(`<blockquote>${formatInline(trimmed.slice(2))}</blockquote>`);
      continue;
    }

    const ulMatch = trimmed.match(/^[-*•]\s+(.*)$/);
    if (ulMatch) {
      if (inOl) { out.push("</ol>"); inOl = false; }
      if (!inUl) { out.push("<ul>"); inUl = true; }
      out.push(`<li>${formatInline(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = trimmed.match(/^\d+\.\s+(.*)$/);
    if (olMatch) {
      if (inUl) { out.push("</ul>"); inUl = false; }
      if (!inOl) { out.push("<ol>"); inOl = true; }
      out.push(`<li>${formatInline(olMatch[1])}</li>`);
      continue;
    }

    closeLists();
    if (trimmed === "") continue;
    out.push(`<p>${formatInline(trimmed)}</p>`);
  }

  closeLists();
  flushTable();

  let finalHtml = out.join("\n");
  mathBlocks.forEach((blk, i) => {
    finalHtml = finalHtml.replace(`@@MATHBLOCK_${i}@@`, blk);
  });
  mathInlines.forEach((inl, i) => {
    finalHtml = finalHtml.replace(`@@MATHINLINE_${i}@@`, inl);
  });
  codeBlocks.forEach((blk, i) => {
    finalHtml = finalHtml.replace(`@@CODEBLOCK_${i}@@`, blk);
  });
  return finalHtml;
}

const chatMessagesEl = document.getElementById("chatMessages");

function scrollChatToBottom() {
  if (!chatMessagesEl) return;
  requestAnimationFrame(() => {
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
  });
}

if (chatMessagesEl) {
  const chatObserver = new MutationObserver(() => scrollChatToBottom());
  chatObserver.observe(chatMessagesEl, { childList: true, subtree: true });
}

function renderChat() {
  if (!chatMessagesEl) return;
  chatMessagesEl.innerHTML = "";

  state.messages.forEach((m) => {
    const div = document.createElement("div");
    div.className = `msg ${m.role}`;
    if (m.role === "user") {
      div.textContent = m.text;
    } else {
      div.innerHTML = renderMarkdown(m.text);
      const art = m.artifact || (m.timetable && Array.isArray(m.timetable.slots) ? { kind: "timetable", ...m.timetable } : null);
      if (art) {
        const card = document.createElement("div");
        card.className = "tt-card";
        const savedRecord = m.savedTimetableId
          ? state.library.find(x => x.id === m.savedTimetableId)
          : null;
        const kind = art.kind || "timetable";
        let metaText = "";
        if (kind === "timetable") metaText = `${art.dayMode || art.dayType || ""} · ${(art.slots || []).length} blocks`;
        else if (kind === "quiz") metaText = `Practice Test · ${(art.questions || []).length} questions`;
        else if (kind === "checklist") {
          const totalItems = (art.sections || []).reduce((acc, s) => acc + (s.items || []).length, 0);
          metaText = `Interactive Checklist · ${totalItems} items`;
        } else if (kind === "html") metaText = "Interactive HTML Study Tool";

        card.innerHTML = `
          <div class="tt-card-head">
            <span class="tt-card-title">${escapeHtml(art.title || "Study Artifact")}</span>
            <div class="tt-card-actions">
              ${savedRecord ? `<button type="button" class="tt-preview-btn">Open Interactive Preview</button>` : ""}
              ${kind === "timetable" ? `<button type="button" class="tt-pdf-btn">Download A4 PDF</button>` : ""}
            </div>
          </div>
          <div class="tt-card-meta">
            <span>${escapeHtml(metaText)}</span>
            ${savedRecord ? `<span class="tt-saved-tag">Saved in My Library</span>` : ""}
          </div>
        `;
        const pdfBtn = card.querySelector(".tt-pdf-btn");
        if (pdfBtn) pdfBtn.addEventListener("click", () => generateTimetablePdf(art));
        const previewBtn = card.querySelector(".tt-preview-btn");
        if (previewBtn && savedRecord) {
          previewBtn.addEventListener("click", () => {
            switchTab("library");
            openTimetablePreview(savedRecord.id);
          });
        }
        div.appendChild(card);
      }
    }
    chatMessagesEl.appendChild(div);
  });
  scrollChatToBottom();
}

async function saveGeneratedTimetableToLibrary(tt, rawJson) {
  const record = createTimetableRecord(tt, rawJson);
  if (!record) return null;

  // Prevent duplicate saves if identical signature was saved in last 5 minutes
  const existing = state.library.find(
    item => item.signature === record.signature && Math.abs((item.createdAt || 0) - record.createdAt) < 5 * 60 * 1000
  );
  if (existing) {
    return existing.id;
  }

  record.syncedToCloud = false;
  state.library.unshift(record);
  updateAllStatsUI();
  saveLocalState();

  await syncTimetableToCloud(record);
  if (state.activeTab === "library") {
    renderLibrary();
  }
  return record.id;
}


function formatAttachedArtifactsForAI(ids = []) {
  if (!Array.isArray(ids) || ids.length === 0) return "";
  const blocks = [];
  for (const id of ids) {
    const item = state.library.find(x => x.id === id);
    if (!item) continue;
    const kind = item.kind || "timetable";
    const us = item.userState || {};
    let payload = {};
    if (kind === "checklist") {
      const checked = us.checked || {};
      payload = {
        id: item.id,
        kind,
        title: item.title,
        subject: item.subject,
        sections: (item.sections || []).map(sec => ({
          heading: sec.heading,
          items: (sec.items || []).map(it => ({
            id: it.id,
            text: it.text,
            tag: it.tag,
            target: it.target,
            checked: Boolean(checked[it.id])
          }))
        }))
      };
    } else if (kind === "quiz") {
      const answers = us.answers || {};
      payload = {
        id: item.id,
        kind,
        title: item.title,
        subject: item.subject,
        submitted: Boolean(us.submitted),
        questions: (item.questions || []).map(q => ({
          id: q.id,
          question: q.question,
          options: q.options,
          correctIndex: q.correctIndex,
          userSelectedIndex: answers[q.id] !== undefined ? answers[q.id] : null
        }))
      };
    } else if (kind === "html") {
      payload = {
        id: item.id,
        kind,
        title: item.title,
        savedUserState: us
      };
    } else {
      payload = {
        id: item.id,
        kind: "timetable",
        title: item.title,
        dayType: item.dayType || item.dayMode,
        dateLabel: item.dateLabel,
        coachNote: item.coachNote,
        slots: item.slots
      };
    }
    blocks.push(JSON.stringify(payload, null, 2));
  }
  if (blocks.length === 0) return "";
  return "\n\nATTACHED LIBRARY ITEMS (LIVE STATE & JSON FROM USER):\n" + blocks.join("\n---\n");
}

async function callGeminiMentor(userPrompt, attachedIds = []) {
  if (!navigator.onLine) {
    throw new Error("You are currently offline. Reconnect to the internet to query the AI Mentor.");
  }

  // Always read the fresh, complete live tracker at submission time
  const liveTrackerText = formatTrackerForAI(state.chapterOverrides);
  const todayStr = new Date().toLocaleDateString("en-IN", {
    weekday: "long", year: "numeric", month: "short", day: "numeric"
  });

  const systemInstruction = `You are a strict, analytical, high-accountability JEE Main 2027 & Class 12 Boards Mentor.
Today's date: ${todayStr}. JEE Main target: January 20, 2027.
Student routine: Sleeps at 3:00 AM, wakes at 9:00 AM.

PERSONALITY & COACHING RULES:
- Be direct, demanding, rational, honest, highly observant, and accountability-focused.
- Call out procrastination, passive reading, or vague plans immediately without sugarcoating.
- Challenge excuses rationally instead of validating them.
- Never deliver generic motivational speeches or praise ordinary tasks.
- Acknowledge genuine improvement ONLY with concrete evidence from the tracker.
- Distinguish clearly between:
  1. Understanding (Notes completed)
  2. Active Revision (Flashcards completed)
  3. Question Solving (Timed PYQs recorded)
- Demand measurable targets (exact chapter, exact PYQ count/year range, time limit, accuracy target).
- When the student had a bad study day, give a practical, no-nonsense recovery triage plan.
- Always wrap mathematical formulas, equations, symbols, and units in '$...$' (inline) or '$$...$$' (display) so they render with KaTeX.

DATA GROUNDING RULES (CRITICAL):
- Use ONLY the LIVE TRACKER TABLE below when evaluating progress or answering about any chapter.
- NEVER claim a chapter has Notes, Flashcards, or PYQs completed if the live tracker says NO or NONE.
- NEVER invent study statistics or rely on outdated earlier chat messages if the tracker has changed.

TIMETABLE GENERATION RULES:
- Core daily work ratio target: 2 : 2 : 3 (Notes Revision : Paper Analysis : Question Solving/PYQs).
- Three day modes:
  1. Free Day (~13.5h net study)
  2. Exam Day (2:00 PM - 5:00 PM exam; MUST include a 5:00 PM - 6:30 PM decompression & light snack break)
  3. Doubt Class Day (4:00 PM - 8:00 PM coaching)
- Prioritize pending high-weightage chapters (>= 1.0 Q) from the live tracker.
- Avoid scheduling already-completed work (Notes=YES, FC=YES, PYQ!=NONE) unnecessarily.
- Include realistic short breaks and specific measurable outcomes.
- Whenever the user asks for a timetable, schedule, or daily plan, include a valid fenced \`\`\`json block at the end of your reply with this exact schema:
\`\`\`json
{
  "title": "JEE 2027 Daily Sprint Plan",
  "dateLabel": "${todayStr}",
  "dayType": "Free Day",
  "coachNote": "One crisp strict rule for today",
  "slots": [
    { "time": "09:30 - 12:30", "category": "Notes Revision", "task": "Specific pending chapter + active recall", "target": "Measurable outcome" }
  ]
}
\`\`\`
- For "dayType", use one of: "Free Day", "Exam Day", or "Doubt Class Day".
- Keep slot descriptions concise so the entire table fits cleanly on a single A4 landscape page.

INTERACTIVE ARTIFACT GENERATION (SAVED TO MY LIBRARY & BUILT-IN PREVIEW):
Besides timetables, you can generate interactive study artifacts that open in the app's Built-in Preview:
1. **Practice Test / Quiz** (when asked for a test, quiz, or MCQ drill): output a fenced \`\`\`json block:
{
  "kind": "quiz",
  "title": "Current Electricity — 5Q High-Yield Drill",
  "subject": "Physics",
  "topic": "Potentiometer & Galvanometer",
  "durationMinutes": 15,
  "coachNote": "Solve without notes. Target 100% accuracy.",
  "questions": [
    { "id": "q1", "question": "Question text with $LaTeX$", "options": ["Option A", "Option B", "Option C", "Option D"], "correctIndex": 0, "explanation": "Detailed step-by-step reason with $LaTeX$" }
  ]
}
2. **Interactive Checklist** (when asked for a topic checklist, revision sheet, or formula drill list): output a fenced \`\`\`json block:
{
  "kind": "checklist",
  "title": "Ray Optics Mastery Checklist",
  "subject": "Physics",
  "coachNote": "Tick only after solving 2022-2025 PYQs.",
  "sections": [
    { "heading": "Core Concepts", "items": [{ "id": "i1", "text": "Snell's Law & TIR", "tag": "High Wt", "target": "15 PYQs" }] }
  ]
}
3. **Custom Interactive HTML Tool** (when asked for a custom interactive app, simulator, flashcard deck, calculator, or anything beyond a quiz/checklist): output a self-contained dark-themed (\`#0B1020\` bg, \`#F1F5F9\` text, \`#8B5CF6\` accent) \`\`\`html block with inline CSS/JS.
   - IMPORTANT FOR HTML STATE PERSISTENCE: The app automatically saves all \`<input>\`, \`<textarea>\`, and \`<select>\` values in the HTML page, AND provides \`window.__JEE_STATE__\` (initial saved object) + \`window.jeeMentorSaveState(obj)\` so user progress persists across reloads without regenerating a new HTML page!
   - When the user attaches an existing Library item (via +), inspect its attached JSON & live userState directly rather than recreating it unnecessarily.
   - IMPORTANT: Wrap every generated quiz, checklist, or timetable JSON inside `<<<JEE_ARTIFACT:json>>> ... <<<END_JEE_ARTIFACT>>>`, and every custom HTML page inside `<<<JEE_ARTIFACT:html>>> ... <<<END_JEE_ARTIFACT>>>` (so it never collides with KaTeX or Markdown backticks). Keep chat text to 1-2 sentences and never duplicate the questions/HTML outside the wrapper.

${liveTrackerText}${formatAttachedArtifactsForAI(attachedIds)}

Coaching Test Calendar:
${BATCH_A_PLANNER}`;

  const rawTurns = state.messages.slice(-11).map(m => ({
    role: m.role === "assistant" ? "model" : "user",
    text: String(m.text || "").trim()
  })).filter(t => t.text.length > 0);

  const lastTurn = rawTurns[rawTurns.length - 1];
  if (!lastTurn || lastTurn.role !== "user" || lastTurn.text !== userPrompt) {
    rawTurns.push({ role: "user", text: userPrompt });
  }

  const normalizedTurns = [];
  for (const t of rawTurns) {
    const prev = normalizedTurns[normalizedTurns.length - 1];
    if (prev && prev.role === t.role) {
      if (prev.text !== t.text) {
        prev.text = `${prev.text}\n\n${t.text}`;
      }
    } else {
      normalizedTurns.push({ role: t.role, text: t.text });
    }
  }
  while (normalizedTurns.length > 0 && normalizedTurns[0].role !== "user") {
    normalizedTurns.shift();
  }

  const contents = normalizedTurns.map(t => ({
    role: t.role,
    parts: [{ text: t.text }]
  }));

  const modelsToTry = [
    state.model,
    ...VALID_MODELS.filter(m => m !== state.model)
  ];

  const apiKey = (state.geminiKey || "").trim();
  let lastErr = null;

  for (const modelName of modelsToTry) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent${apiKey ? `?key=${encodeURIComponent(apiKey)}` : ""}`;
    const body = {
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents
    };
    if (modelName !== "gemini-3.5-flash-lite") {
      body.generationConfig = { temperature: 0.5 };
    }

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!res.ok) {
        const errTxt = await res.text();
        lastErr = `Model ${modelName} HTTP ${res.status}: ${errTxt.slice(0, 160)}`;
        if (res.status === 400 || res.status === 401 || res.status === 403) {
          if (errTxt.toLowerCase().includes("api key")) {
            throw new Error("Invalid or missing Gemini API key. Open Settings (bottom-left) and verify your API key.");
          }
        }
        continue;
      }
      const data = await res.json();
      const replyText = data?.candidates?.[0]?.content?.parts?.map(p => p.text).join("") || "";
      if (replyText) return replyText;
    } catch (err) {
      if (err.message.includes("API key")) throw err;
      lastErr = err.message;
    }
  }
  throw new Error(lastErr || "Unable to reach Gemini endpoint. Open Settings and verify your Gemini API key.");
}

async function handleSendPrompt(promptText) {
  const text = promptText.trim();
  if (!text || isSending) return;
  isSending = true;

  const attachedIds = [...state.attachedArtifactIds];
  const attachedNames = attachedIds
    .map(id => state.library.find(x => x.id === id)?.title)
    .filter(Boolean);
  const displayUserText = attachedNames.length > 0
    ? `${text}\n[Attached from My Library: ${attachedNames.join(", ")}]`
    : text;

  state.attachedArtifactIds = [];
  renderAttachedChips();

  state.messages.push({ role: "user", text: displayUserText });
  state.messagesUpdatedAt = Date.now();
  renderChat();

  const typingDiv = document.createElement("div");
  typingDiv.className = "msg assistant";
  typingDiv.textContent = "Analyzing live tracker & formulating response...";
  chatMessagesEl.appendChild(typingDiv);
  scrollChatToBottom();

  const sendBtn = document.getElementById("sendBtn");
  if (sendBtn) sendBtn.disabled = true;

  try {
    const rawReply = await callGeminiMentor(displayUserText, attachedIds);
    const { cleanText, artifact, rawJson } = extractArtifactFromReply(rawReply);

    let savedTimetableId = null;
    if (artifact) {
      savedTimetableId = await saveGeneratedTimetableToLibrary(artifact, rawJson);
    }

    const fallbackMsg = artifact
      ? `Created **${artifact.title || "Interactive Item"}** and saved it to **My Library**.`
      : rawReply;

    state.messages.push({
      role: "assistant",
      text: cleanText || fallbackMsg,
      artifact,
      timetable: artifact && artifact.kind === "timetable" ? artifact : null,
      savedTimetableId
    });
    state.messagesUpdatedAt = Date.now();
  } catch (err) {
    state.messages.push({
      role: "assistant",
      text: `**Connection Notice:** ${err.message}\n\nOpen **Settings** (bottom-left on desktop, top-right on mobile) to verify your Gemini API key.`
    });
    state.messagesUpdatedAt = Date.now();
  } finally {
    isSending = false;
    if (sendBtn) sendBtn.disabled = false;
    renderChat();
    await persistState();
  }
}

function renderSyllabusSheet() {
  const page = SYLLABUS_PAGES[state.activePage];
  const sheet = document.getElementById("syllabusSheet");
  if (!page || !sheet) return;

  const searchQ = state.trackerSearch.trim().toLowerCase();
  const statusFilter = state.trackerStatusFilter;

  let html = `
    <div class="sheet-header">
      <h2>${escapeHtml(page.subject)} — JEE Main 2027 Syllabus &amp; PYQ Form</h2>
      <span>${escapeHtml(page.subtitle)}</span>
    </div>
    <div class="table-scroll">
      <table class="syl-table">
        <thead>
          <tr>
            <th>Chapter Name</th>
            <th style="width:120px;">2027 Exp. Wt.</th>
            <th class="chk-cell">Notes</th>
            <th class="chk-cell">Flashcards</th>
            <th class="pyq-cell">PYQ / Done</th>
            <th class="status-cell">Status</th>
          </tr>
        </thead>
        <tbody>
  `;

  let visibleCount = 0;

  for (const grp of page.groups) {
    const filteredRows = grp.rows.filter(r => {
      const ov = state.chapterOverrides[r.id] || {};
      const notes = ov.notes !== undefined ? Boolean(ov.notes) : Boolean(r.notes);
      const fc = ov.fc !== undefined ? Boolean(ov.fc) : Boolean(r.fc);
      const pyq = ov.pyq !== undefined ? String(ov.pyq).trim() : String(r.pyq || "").trim();
      const doneParts = (notes ? 1 : 0) + (fc ? 1 : 0) + (pyq ? 1 : 0);
      const status = doneParts === 3 ? "completed" : doneParts === 0 ? "empty" : "partial";

      if (statusFilter !== "all" && status !== statusFilter) return false;
      if (searchQ && !r.name.toLowerCase().includes(searchQ)) return false;
      return true;
    });

    if (filteredRows.length === 0) continue;
    visibleCount += filteredRows.length;

    html += `<tr class="syl-group-row"><td colspan="6">${escapeHtml(grp.title)}</td></tr>`;
    for (const r of filteredRows) {
      const ov = state.chapterOverrides[r.id] || {};
      const notes = ov.notes !== undefined ? Boolean(ov.notes) : Boolean(r.notes);
      const fc = ov.fc !== undefined ? Boolean(ov.fc) : Boolean(r.fc);
      const pyq = ov.pyq !== undefined ? String(ov.pyq).trim() : String(r.pyq || "").trim();
      const doneParts = (notes ? 1 : 0) + (fc ? 1 : 0) + (pyq ? 1 : 0);
      const status = doneParts === 3 ? "completed" : doneParts === 0 ? "empty" : "partial";
      const statusLabel = status === "completed" ? "Done" : status === "partial" ? "Partial" : "Pending";

      html += `
        <tr data-tr-id="${r.id}">
          <td>${escapeHtml(r.name)}</td>
          <td class="mono" style="font-size:0.78rem;color:var(--text-secondary);">${escapeHtml(r.wt)}</td>
          <td class="chk-cell"><input type="checkbox" class="form-check" data-row-id="${r.id}" data-field="notes" ${notes ? "checked" : ""} /></td>
          <td class="chk-cell"><input type="checkbox" class="form-check" data-row-id="${r.id}" data-field="fc" ${fc ? "checked" : ""} /></td>
          <td class="pyq-cell"><input type="text" class="pyq-input" data-row-id="${r.id}" data-field="pyq" value="${escapeHtml(pyq)}" placeholder="2024 / 45" /></td>
          <td class="status-cell"><span class="row-status-pill ${status}" data-status-pill="${r.id}">${statusLabel}</span></td>
        </tr>
      `;
    }
  }

  if (visibleCount === 0) {
    html += `<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--text-secondary);">No chapters match your current filter.</td></tr>`;
  }

  html += `</tbody></table></div>`;
  sheet.innerHTML = html;

  const updateRowPill = (rowId) => {
    const tr = sheet.querySelector(`tr[data-tr-id="${rowId}"]`);
    const pill = sheet.querySelector(`[data-status-pill="${rowId}"]`);
    if (!tr || !pill) return;
    const nChk = tr.querySelector('input[data-field="notes"]')?.checked;
    const fChk = tr.querySelector('input[data-field="fc"]')?.checked;
    const pVal = tr.querySelector('input[data-field="pyq"]')?.value.trim();
    const parts = (nChk ? 1 : 0) + (fChk ? 1 : 0) + (pVal ? 1 : 0);
    const st = parts === 3 ? "completed" : parts === 0 ? "empty" : "partial";
    pill.className = `row-status-pill ${st}`;
    pill.textContent = st === "completed" ? "Done" : st === "partial" ? "Partial" : "Pending";
  };

  sheet.querySelectorAll("input.form-check").forEach(chk => {
    chk.addEventListener("change", async () => {
      const rowId = chk.dataset.rowId;
      const field = chk.dataset.field;
      state.chapterOverrides[rowId] = {
        ...(state.chapterOverrides[rowId] || {}),
        [field]: chk.checked,
        updatedAt: Date.now()
      };
      updateRowPill(rowId);
      updateAllStatsUI();
      await persistState();
    });
  });

  sheet.querySelectorAll("input.pyq-input").forEach(inp => {
    inp.addEventListener("input", () => {
      const rowId = inp.dataset.rowId;
      state.chapterOverrides[rowId] = {
        ...(state.chapterOverrides[rowId] || {}),
        pyq: inp.value.trim(),
        updatedAt: Date.now()
      };
      updateRowPill(rowId);
      updateAllStatsUI();
      clearTimeout(pyqPersistTimer);
      pyqPersistTimer = setTimeout(() => {
        persistState();
      }, 450);
    });

    inp.addEventListener("change", async () => {
      clearTimeout(pyqPersistTimer);
      const rowId = inp.dataset.rowId;
      state.chapterOverrides[rowId] = {
        ...(state.chapterOverrides[rowId] || {}),
        pyq: inp.value.trim(),
        updatedAt: Date.now()
      };
      updateRowPill(rowId);
      updateAllStatsUI();
      await persistState();
    });
  });
}

/* My Library & Built-in Timetable Preview */
function getDayBadgeClass(dayMode) {
  const m = normalizeDayMode(dayMode);
  if (m === "Exam Day") return "exam";
  if (m === "Doubt Class Day") return "doubt";
  return "free";
}

function getCategoryPillClass(cat) {
  const c = String(cat || "").toLowerCase();
  if (c.includes("note")) return "cat-notes";
  if (c.includes("pyq") || c.includes("question") || c.includes("solv")) return "cat-pyq";
  if (c.includes("analysis") || c.includes("review")) return "cat-analysis";
  if (c.includes("exam") || c.includes("doubt") || c.includes("class")) return "cat-exam";
  if (c.includes("break") || c.includes("decomp") || c.includes("rest") || c.includes("meal")) return "cat-break";
  return "cat-default";
}

function renderLibrary() {
  const listPane = document.getElementById("libraryListPane");
  const previewPane = document.getElementById("libraryPreviewPane");
  const grid = document.getElementById("libraryGrid");
  const loadingEl = document.getElementById("libraryLoadingState");
  const emptyEl = document.getElementById("libraryEmptyState");
  const totalPill = document.getElementById("libraryTotalPill");

  if (!listPane || !previewPane || !grid) return;

  if (state.previewTimetableId) {
    const item = state.library.find(x => x.id === state.previewTimetableId);
    if (item) {
      listPane.classList.add("hidden");
      previewPane.classList.remove("hidden");
      renderTimetablePreviewCard(item);
      return;
    } else {
      state.previewTimetableId = null;
    }
  }

  previewPane.classList.add("hidden");
  listPane.classList.remove("hidden");

  if (totalPill) {
    totalPill.textContent = `${state.library.length} Saved Timetable${state.library.length === 1 ? "" : "s"}`;
  }

  if (state.libraryLoading) {
    loadingEl.classList.remove("hidden");
    emptyEl.classList.add("hidden");
    grid.innerHTML = "";
    return;
  }

  loadingEl.classList.add("hidden");

  const filtered = filterAndSearchTimetables(state.library, {
    query: state.librarySearch,
    dayType: state.libraryDayFilter
  });

  if (filtered.length === 0) {
    emptyEl.classList.remove("hidden");
    const emptyMsg = document.getElementById("libraryEmptyMsg");
    if (emptyMsg) {
      emptyMsg.textContent = state.library.length === 0
        ? "Ask the Study Mentor to generate a Free Day, Exam Day, or Doubt Class Day timetable. Every valid plan is saved here automatically."
        : "No saved timetables match your current search or day-mode filter.";
    }
    grid.innerHTML = "";
    return;
  }

  emptyEl.classList.add("hidden");
  grid.innerHTML = filtered.map(item => {
    const kind = item.kind || "timetable";
    let badgeText = "";
    let badgeCls = "";
    let countMeta = "";

    if (kind === "quiz") {
      badgeText = "Practice Test";
      badgeCls = "quiz";
      countMeta = `${(item.questions || []).length} questions`;
    } else if (kind === "checklist") {
      badgeText = "Checklist";
      badgeCls = "checklist";
      const totalItems = (item.sections || []).reduce((acc, s) => acc + (s.items || []).length, 0);
      countMeta = `${totalItems} items`;
    } else if (kind === "html") {
      badgeText = "Interactive HTML";
      badgeCls = "html";
      countMeta = "Custom Tool";
    } else {
      const dayMode = item.dayMode || normalizeDayMode(item.dayType);
      badgeText = dayMode;
      badgeCls = getDayBadgeClass(dayMode);
      countMeta = `${(item.slots || []).length} blocks`;
    }

    const createdStr = item.createdAt
      ? new Date(item.createdAt).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
      : item.dateLabel;

    return `
      <article class="lib-card" data-lib-id="${escapeHtml(item.id)}">
        <div class="lib-card-top">
          <h3 class="lib-card-title">${escapeHtml(item.title)}</h3>
          <span class="day-badge ${badgeCls}">${escapeHtml(badgeText)}</span>
        </div>
        <div class="lib-card-meta">${escapeHtml(item.dateLabel || "")} · Created ${escapeHtml(createdStr)} · ${escapeHtml(countMeta)}</div>
        <div class="lib-card-note">${escapeHtml(item.coachNote || "")}</div>
        <div class="lib-card-actions">
          <button type="button" class="t-btn active lib-preview-btn">Open Preview</button>
          ${kind === "timetable" ? `<button type="button" class="t-btn lib-pdf-btn">Download PDF</button>` : ""}
          <button type="button" class="t-btn danger-outline lib-del-btn" style="margin-left:auto;">Delete</button>
        </div>
      </article>
    `;
  }).join("");

  grid.querySelectorAll(".lib-card").forEach(card => {
    const id = card.dataset.libId;
    const item = state.library.find(x => x.id === id);
    if (!item) return;

    card.querySelector(".lib-preview-btn").addEventListener("click", () => openTimetablePreview(id));
    const pdfBtn = card.querySelector(".lib-pdf-btn");
    if (pdfBtn) pdfBtn.addEventListener("click", () => generateTimetablePdf(item));
    card.querySelector(".lib-del-btn").addEventListener("click", () => deleteTimetableFromLibrary(id));
  });
}

function openTimetablePreview(id) {
  state.previewTimetableId = id;
  renderLibrary();
}

function renderTimetablePreviewCard(item) {
  const container = document.getElementById("timetablePreviewCard");
  if (!container) return;

  const kind = item.kind || "timetable";
  const pdfBtn = document.getElementById("previewDownloadPdfBtn");
  if (pdfBtn) pdfBtn.classList.toggle("hidden", kind !== "timetable");

  const createdStr = item.createdAt
    ? new Date(item.createdAt).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : "";

  if (kind === "quiz") {
    renderQuizPreview(container, item, createdStr);
    return;
  }
  if (kind === "checklist") {
    renderChecklistPreview(container, item, createdStr);
    return;
  }
  if (kind === "html") {
    renderHtmlPreview(container, item, createdStr);
    return;
  }

  const dayMode = item.dayMode || normalizeDayMode(item.dayType);
  const badgeCls = getDayBadgeClass(dayMode);
  const rowsHtml = (item.slots || []).map(slot => `
    <tr>
      <td class="mono" style="font-weight:600;white-space:nowrap;">${escapeHtml(slot.time)}</td>
      <td><span class="cat-pill ${getCategoryPillClass(slot.category)}">${escapeHtml(slot.category)}</span></td>
      <td>${escapeHtml(slot.task)}</td>
      <td style="color:var(--text-secondary);">${escapeHtml(slot.target)}</td>
    </tr>
  `).join("");

  container.innerHTML = `
    <div class="preview-head">
      <div>
        <h2>${escapeHtml(item.title)}</h2>
        <div class="preview-meta-row">
          <span>Date: ${escapeHtml(item.dateLabel)}</span>
          ${createdStr ? `<span>Saved: ${escapeHtml(createdStr)}</span>` : ""}
          <span>Blocks: ${(item.slots || []).length}</span>
        </div>
      </div>
      <span class="day-badge ${badgeCls}">${escapeHtml(item.dayType || dayMode)}</span>
    </div>

    <div class="coach-callout">
      <strong>Coach Rule:</strong> ${escapeHtml(item.coachNote || "No passive reading. Timed PYQ sets only.")}
    </div>

    <table class="preview-table">
      <thead>
        <tr>
          <th style="width:150px;">Time Window</th>
          <th style="width:150px;">Category</th>
          <th>Exact Action &amp; Chapter</th>
          <th style="width:260px;">Target / Rule</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>
  `;
}

function renderQuizPreview(container, item, createdStr) {
  item.userState = item.userState || {};
  const answers = item.userState.answers || {};
  const submitted = Boolean(item.userState.submitted);
  const questions = item.questions || [];
  const letters = ["A", "B", "C", "D", "E"];

  let correctCount = 0;
  if (submitted) {
    questions.forEach(q => {
      if (answers[q.id] === q.correctIndex) correctCount++;
    });
  }

  const qHtml = questions.map((q, idx) => {
    const chosen = answers[q.id];
    const optsHtml = (q.options || []).map((opt, oIdx) => {
      let cls = "quiz-opt-btn";
      if (submitted) {
        if (oIdx === q.correctIndex) cls += " correct";
        else if (chosen === oIdx) cls += " wrong";
      } else if (chosen === oIdx) {
        cls += " selected";
      }
      return `
        <button type="button" class="${cls}" data-qid="${escapeHtml(q.id)}" data-oidx="${oIdx}" ${submitted ? "disabled" : ""}>
          <span class="quiz-opt-letter">${letters[oIdx] || oIdx + 1}.</span>
          <span>${renderMarkdown(opt)}</span>
        </button>
      `;
    }).join("");

    const expHtml = submitted
      ? `<div class="quiz-explanation"><strong>Reason / Solution:</strong> ${renderMarkdown(q.explanation)}</div>`
      : "";

    return `
      <div class="quiz-q-card">
        <div class="quiz-q-header">
          <span>Question ${idx + 1} of ${questions.length}</span>
          ${q.topic ? `<span>${escapeHtml(q.topic)}</span>` : ""}
        </div>
        <div class="quiz-q-text">${renderMarkdown(q.question)}</div>
        <div class="quiz-options">${optsHtml}</div>
        ${expHtml}
      </div>
    `;
  }).join("");

  container.innerHTML = `
    <div class="preview-head">
      <div>
        <h2>${escapeHtml(item.title)}</h2>
        <div class="preview-meta-row">
          <span>Subject: ${escapeHtml(item.subject || "Mixed")}</span>
          <span>Duration: ${item.durationMinutes || 15} min</span>
          ${createdStr ? `<span>Saved: ${escapeHtml(createdStr)}</span>` : ""}
        </div>
      </div>
      <span class="day-badge quiz">Practice Test</span>
    </div>

    ${item.coachNote ? `<div class="coach-callout"><strong>Coach Rule:</strong> ${escapeHtml(item.coachNote)}</div>` : ""}

    <div class="quiz-score-banner">
      <div>
        ${submitted
          ? `<strong>Score: ${correctCount} / ${questions.length}</strong> (${Math.round((correctCount / Math.max(1, questions.length)) * 100)}% accuracy)`
          : `<strong>${Object.keys(answers).length} / ${questions.length}</strong> answered`}
      </div>
      <div class="tool-cluster">
        ${!submitted
          ? `<button type="button" class="t-btn active" id="submitQuizBtn">Submit &amp; Check Answers</button>`
          : `<button type="button" class="t-btn" id="resetQuizBtn">Retake Test</button>`}
      </div>
    </div>

    <div class="quiz-runner">${qHtml}</div>
  `;

  container.querySelectorAll(".quiz-opt-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (item.userState.submitted) return;
      const qid = btn.dataset.qid;
      const oidx = Number(btn.dataset.oidx);
      item.userState.answers = { ...(item.userState.answers || {}), [qid]: oidx };
      renderQuizPreview(container, item, createdStr);
      saveLocalState();
      await syncTimetableToCloud(item);
    });
  });

  container.querySelector("#submitQuizBtn")?.addEventListener("click", async () => {
    item.userState.submitted = true;
    renderQuizPreview(container, item, createdStr);
    saveLocalState();
    await syncTimetableToCloud(item);
  });

  container.querySelector("#resetQuizBtn")?.addEventListener("click", async () => {
    item.userState = { answers: {}, submitted: false };
    renderQuizPreview(container, item, createdStr);
    saveLocalState();
    await syncTimetableToCloud(item);
  });
}

function renderChecklistPreview(container, item, createdStr) {
  item.userState = item.userState || {};
  const checked = item.userState.checked || {};
  const sections = item.sections || [];
  let total = 0;
  let done = 0;
  sections.forEach(sec => {
    (sec.items || []).forEach(it => {
      total++;
      if (checked[it.id]) done++;
    });
  });
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  const secHtml = sections.map(sec => `
    <div class="chk-section">
      <h3>${escapeHtml(sec.heading)}</h3>
      ${(sec.items || []).map(it => {
        const isDone = Boolean(checked[it.id]);
        return `
          <label class="chk-item-row ${isDone ? "done" : ""}">
            <input type="checkbox" class="form-check chk-artifact-box" data-item-id="${escapeHtml(it.id)}" ${isDone ? "checked" : ""} />
            <div class="chk-item-body">
              <div class="chk-item-text">${renderMarkdown(it.text)}</div>
              ${(it.tag || it.target) ? `<div class="chk-item-meta">${escapeHtml([it.tag, it.target].filter(Boolean).join(" · "))}</div>` : ""}
            </div>
          </label>
        `;
      }).join("")}
    </div>
  `).join("");

  container.innerHTML = `
    <div class="preview-head">
      <div>
        <h2>${escapeHtml(item.title)}</h2>
        <div class="preview-meta-row">
          <span>Subject: ${escapeHtml(item.subject || "General")}</span>
          ${createdStr ? `<span>Saved: ${escapeHtml(createdStr)}</span>` : ""}
        </div>
      </div>
      <span class="day-badge checklist">Checklist</span>
    </div>

    ${item.coachNote ? `<div class="coach-callout"><strong>Coach Rule:</strong> ${escapeHtml(item.coachNote)}</div>` : ""}

    <div class="chk-progress-wrap" style="margin-bottom:16px;">
      <div class="chk-progress-meta">
        <span>Completion: ${done} / ${total} items (${pct}%)</span>
        <button type="button" class="t-btn" id="resetChecklistBtn">Reset Checks</button>
      </div>
      <div class="progress-track"><div class="progress-fill success" style="width:${pct}%"></div></div>
    </div>

    <div class="checklist-runner">${secHtml}</div>
  `;

  container.querySelectorAll(".chk-artifact-box").forEach(box => {
    box.addEventListener("change", async () => {
      const id = box.dataset.itemId;
      item.userState.checked = { ...(item.userState.checked || {}), [id]: box.checked };
      renderChecklistPreview(container, item, createdStr);
      saveLocalState();
      await syncTimetableToCloud(item);
    });
  });

  container.querySelector("#resetChecklistBtn")?.addEventListener("click", async () => {
    item.userState.checked = {};
    renderChecklistPreview(container, item, createdStr);
    saveLocalState();
    await syncTimetableToCloud(item);
  });
}

function buildHtmlWithStateBridge(rawHtml, item) {
  const savedJson = JSON.stringify(item.userState || {}).replace(/</g, "\u003c");
  const artIdJson = JSON.stringify(item.id);
  const bridgeScript = `
<script>
(function(){
  const ART_ID = ${artIdJson};
  let __state = ${savedJson};
  if (!__state || typeof __state !== "object") __state = {};
  window.__JEE_STATE__ = __state;
  window.jeeMentorGetState = function(){ return __state; };
  function postState() {
    try { window.parent.postMessage({ type: "jee-html-state", artifactId: ART_ID, state: __state }, "*"); } catch(_) {}
  }
  (function polyfillStorage(){
    function makeStore(bucketKey) {
      return {
        getItem: function(k) {
          var b = (__state && __state[bucketKey]) || {};
          return Object.prototype.hasOwnProperty.call(b, k) ? String(b[k]) : null;
        },
        setItem: function(k, v) {
          if (!__state[bucketKey]) __state[bucketKey] = {};
          __state[bucketKey][String(k)] = String(v);
          postState();
        },
        removeItem: function(k) {
          if (__state[bucketKey]) { delete __state[bucketKey][String(k)]; postState(); }
        },
        clear: function() { __state[bucketKey] = {}; postState(); }
      };
    }
    try { Object.defineProperty(window, "localStorage", { value: makeStore("__ls"), configurable: true }); } catch(_) {}
    try { Object.defineProperty(window, "sessionStorage", { value: makeStore("__ss"), configurable: true }); } catch(_) {}
  })();
  window.jeeMentorSaveState = function(nextState) {
    if (nextState && typeof nextState === "object") {
      __state = nextState;
      window.__JEE_STATE__ = __state;
      postState();
    }
  };
  function fieldKey(el, idx) {
    return el.id || el.name || ("__auto_field_" + idx);
  }
  function syncFieldsFromState() {
    const fields = document.querySelectorAll("input, textarea, select");
    const savedFields = (__state && __state.__fields) || {};
    fields.forEach((el, idx) => {
      const k = fieldKey(el, idx);
      if (!(k in savedFields)) return;
      if (el.type === "checkbox" || el.type === "radio") {
        el.checked = Boolean(savedFields[k]);
      } else {
        el.value = savedFields[k];
      }
    });
  }
  function captureFieldsToState() {
    const fields = document.querySelectorAll("input, textarea, select");
    const nextFields = Object.assign({}, (__state && __state.__fields) || {});
    fields.forEach((el, idx) => {
      const k = fieldKey(el, idx);
      if (el.type === "checkbox" || el.type === "radio") {
        nextFields[k] = Boolean(el.checked);
      } else {
        nextFields[k] = el.value;
      }
    });
    __state = Object.assign({}, __state, { __fields: nextFields });
    window.__JEE_STATE__ = __state;
    postState();
  }
  document.addEventListener("DOMContentLoaded", function() {
    syncFieldsFromState();
    document.addEventListener("input", captureFieldsToState, true);
    document.addEventListener("change", captureFieldsToState, true);
  });
})();
</script>`;

  const html = String(rawHtml || "<p style='color:#F1F5F9;font-family:sans-serif;padding:20px;'>Empty HTML content.</p>");
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => m + bridgeScript);
  }
  return bridgeScript + html;
}

function renderHtmlPreview(container, item, createdStr) {
  container.innerHTML = `
    <div class="preview-head">
      <div>
        <h2>${escapeHtml(item.title)}</h2>
        <div class="preview-meta-row">
          <span>Date: ${escapeHtml(item.dateLabel || "")}</span>
          ${createdStr ? `<span>Saved: ${escapeHtml(createdStr)}</span>` : ""}
          <span style="color:var(--success);">Auto-saves interactive inputs</span>
        </div>
      </div>
      <span class="day-badge html">Interactive HTML</span>
    </div>
    ${item.coachNote ? `<div class="coach-callout"><strong>Note:</strong> ${escapeHtml(item.coachNote)}</div>` : ""}
    <iframe class="html-preview-frame" sandbox="allow-scripts allow-forms allow-modals" referrerpolicy="no-referrer"></iframe>
  `;
  const frame = container.querySelector(".html-preview-frame");
  if (frame) {
    activeHtmlFrame = frame;
    activeHtmlItemId = item.id;
    frame.srcdoc = buildHtmlWithStateBridge(item.html, item);
  }
}

async function deleteTimetableFromLibrary(id) {
  state.library = state.library.filter(item => item.id !== id);
  if (state.previewTimetableId === id) {
    state.previewTimetableId = null;
  }
  updateAllStatsUI();
  saveLocalState();
  renderLibrary();
  await deleteTimetableFromCloud(id);
}

function showAuthFeedback(msg, isError = false) {
  const box = document.getElementById("authFeedbackBox");
  if (!box) return;
  if (!msg) {
    box.classList.add("hidden");
    box.textContent = "";
    return;
  }
  box.textContent = msg;
  box.className = `feedback-banner ${isError ? "error" : "success"}`;
  box.classList.remove("hidden");
}

async function initFirebase() {
  const authBox = document.getElementById("authStatusBox");
  const formFields = document.getElementById("authFormFields");
  const signedInActions = document.getElementById("signedInActions");

  try {
    const app = initializeApp(FIREBASE_CONFIG);
    auth = getAuth(app);
    db = getFirestore(app);
    await setPersistence(auth, browserLocalPersistence);

    onAuthStateChanged(auth, async (user) => {
      state.user = user;
      if (user) {
        const displayId = user.email || user.displayName || user.uid.slice(0, 8);
        authBox.innerHTML = `Signed in as <strong>${escapeHtml(displayId)}</strong> (UID isolated · Project: <code>jee-cards</code>)`;
        formFields.classList.add("hidden");
        signedInActions.classList.remove("hidden");

        // Load user-scoped local cache first so offline edits are preserved
        const userLocal = loadLocalState(user.uid);
        setSyncIndicator(navigator.onLine ? "loading" : "offline");
        state.libraryLoading = true;
        if (state.activeTab === "library") renderLibrary();

        if (navigator.onLine) {
          try {
            // 1. Pull and merge main state (never overwrite newer local edits with older cloud data)
            const snap = await getDoc(doc(db, "users", user.uid, "jee_mentor_state", "main"));
            let needsMainPush = state.pendingSync;

            if (snap.exists()) {
              const cloud = snap.data();
              const mergeRes = mergeChapterOverrides(state.chapterOverrides, cloud.chapterOverrides || {});
              state.chapterOverrides = mergeRes.merged;
              if (mergeRes.needsCloudPush) needsMainPush = true;

              const cloudMsgTs = typeof cloud.messagesUpdatedAt === "number" ? cloud.messagesUpdatedAt : (cloud.updatedAt || 0);
              if (Array.isArray(cloud.messages) && cloud.messages.length > 0) {
                if (state.messages.length <= 1 || cloudMsgTs > state.messagesUpdatedAt) {
                  state.messages = cloud.messages;
                  state.messagesUpdatedAt = cloudMsgTs;
                } else if (state.messagesUpdatedAt > cloudMsgTs) {
                  needsMainPush = true;
                }
              }
            } else {
              needsMainPush = true;
            }

            // 2. Pull My Library collection from Firestore
            const libSnap = await getDocs(
              query(collection(db, "users", user.uid, "timetables"), orderBy("createdAt", "desc"))
            );
            const cloudItems = [];
            libSnap.forEach(d => {
              const data = d.data();
              if (data && !state.pendingLibraryDeletes.includes(d.id)) {
                cloudItems.push({ ...data, id: d.id, syncedToCloud: true });
              }
            });

            // Merge any unsynced local timetables (created offline)
            const cloudIds = new Set(cloudItems.map(x => x.id));
            const unsyncedLocal = state.library.filter(x => !cloudIds.has(x.id) && !x.syncedToCloud);
            state.library = [...unsyncedLocal, ...cloudItems].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

            for (const item of unsyncedLocal) {
              await syncTimetableToCloud(item);
            }
            for (const delId of [...state.pendingLibraryDeletes]) {
              await deleteTimetableFromCloud(delId);
            }

            if (needsMainPush) {
              await persistState();
            } else {
              state.pendingSync = false;
              state.lastSyncedAt = Date.now();
              saveLocalState(user.uid);
              setSyncIndicator("synced");
            }
          } catch (syncErr) {
            console.warn("Initial cloud pull:", syncErr);
            setSyncIndicator("error", syncErr.message);
          }
        }

        state.libraryLoading = false;
        renderChat();
        updateAllStatsUI();
        if (state.activeTab === "tracker") renderSyllabusSheet();
        if (state.activeTab === "library") renderLibrary();
      } else {
        // Signed out: switch cleanly to guest local storage
        state.chapterOverrides = {};
        state.messages = [{ ...INITIAL_WELCOME_MESSAGE }];
        state.messagesUpdatedAt = 0;
        state.library = [];
        state.pendingLibraryDeletes = [];
        state.previewTimetableId = null;
        loadLocalState(null);

        setSyncIndicator(navigator.onLine ? "local" : "offline");
        authBox.textContent = "Not signed in. Sign in below to sync your tracker, chat, and My Library across devices.";
        formFields.classList.remove("hidden");
        signedInActions.classList.add("hidden");

        renderChat();
        updateAllStatsUI();
        if (state.activeTab === "tracker") renderSyllabusSheet();
        if (state.activeTab === "library") renderLibrary();
      }
    });
  } catch (err) {
    setSyncIndicator("error", err.message);
    if (authBox) authBox.textContent = `Firebase init note: ${err.message}`;
  }
}

function switchTab(tabName) {
  state.activeTab = tabName;
  const views = {
    coach: document.getElementById("coachView"),
    tracker: document.getElementById("trackerView"),
    library: document.getElementById("libraryView")
  };
  const btns = {
    coach: document.getElementById("navCoachBtn"),
    tracker: document.getElementById("navTrackerBtn"),
    library: document.getElementById("navLibraryBtn")
  };

  Object.keys(views).forEach(k => {
    if (views[k]) views[k].classList.toggle("hidden", k !== tabName);
    if (btns[k]) btns[k].classList.toggle("active", k === tabName);
  });

  if (tabName === "coach") {
    scrollChatToBottom();
  } else if (tabName === "tracker") {
    renderSyllabusSheet();
  } else if (tabName === "library") {
    renderLibrary();
  }
}


function renderAttachedChips() {
  const bar = document.getElementById("attachedArtifactsBar");
  if (!bar) return;
  if (!state.attachedArtifactIds.length) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  bar.classList.remove("hidden");
  bar.innerHTML = state.attachedArtifactIds.map(id => {
    const item = state.library.find(x => x.id === id);
    if (!item) return "";
    return `
      <span class="attached-chip">
        <span>◫ ${escapeHtml(item.title)}</span>
        <button type="button" class="attached-chip-remove" data-remove-attach="${escapeHtml(id)}" aria-label="Remove attachment">×</button>
      </span>
    `;
  }).join("");

  bar.querySelectorAll("[data-remove-attach]").forEach(btn => {
    btn.addEventListener("click", () => {
      const remId = btn.dataset.removeAttach;
      state.attachedArtifactIds = state.attachedArtifactIds.filter(x => x !== remId);
      renderAttachedChips();
    });
  });
}

function renderAttachList() {
  const listEl = document.getElementById("attachListContainer");
  if (!listEl) return;
  const items = filterAndSearchTimetables(state.library, {
    query: state.attachSearch,
    dayType: state.attachFilter
  });

  if (items.length === 0) {
    listEl.innerHTML = `<div style="padding:20px;text-align:center;color:var(--text-secondary);font-size:0.84rem;">No matching items in My Library yet.</div>`;
    return;
  }

  listEl.innerHTML = items.map(item => {
    const isSel = state.attachedArtifactIds.includes(item.id);
    const kind = item.kind || "timetable";
    const label = kind === "quiz" ? "Practice Test" : kind === "checklist" ? "Checklist" : kind === "html" ? "Interactive HTML" : (item.dayMode || "Timetable");
    return `
      <button type="button" class="attach-item ${isSel ? "selected" : ""}" data-attach-id="${escapeHtml(item.id)}">
        <div class="attach-item-info">
          <span class="attach-item-title">${escapeHtml(item.title)}</span>
          <span class="attach-item-meta">${escapeHtml(label)} · ${escapeHtml(item.dateLabel || "")}</span>
        </div>
        <span class="day-badge ${kind === "timetable" ? getDayBadgeClass(item.dayMode) : kind}">${isSel ? "Attached ✓" : "Attach"}</span>
      </button>
    `;
  }).join("");

  listEl.querySelectorAll("[data-attach-id]").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.attachId;
      if (state.attachedArtifactIds.includes(id)) {
        state.attachedArtifactIds = state.attachedArtifactIds.filter(x => x !== id);
      } else {
        state.attachedArtifactIds.push(id);
      }
      renderAttachedChips();
      renderAttachList();
    });
  });
}

window.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "jee-html-state") return;
  if (!activeHtmlFrame || event.source !== activeHtmlFrame.contentWindow) return;
  if (!data.artifactId || data.artifactId !== activeHtmlItemId) return;

  const item = state.library.find(x => x.id === data.artifactId);
  if (!item) return;
  item.userState = data.state && typeof data.state === "object" ? data.state : {};
  saveLocalState();
  clearTimeout(htmlStateSyncTimer);
  htmlStateSyncTimer = setTimeout(() => {
    syncTimetableToCloud(item);
  }, 500);
});

function bindEvents() {
  document.getElementById("navCoachBtn")?.addEventListener("click", () => switchTab("coach"));
  document.getElementById("navTrackerBtn")?.addEventListener("click", () => switchTab("tracker"));
  document.getElementById("navLibraryBtn")?.addEventListener("click", () => switchTab("library"));
  document.getElementById("goToMentorBtn")?.addEventListener("click", () => switchTab("coach"));

  document.querySelectorAll(".quick-chip").forEach(btn => {
    btn.addEventListener("click", () => handleSendPrompt(btn.dataset.prompt));
  });

  const chatForm = document.getElementById("chatForm");
  const chatInput = document.getElementById("chatInput");
  chatForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const val = chatInput.value;
    chatInput.value = "";
    handleSendPrompt(val);
  });

  chatInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      chatForm.dispatchEvent(new Event("submit"));
    }
  });

  // Tracker controls
  document.querySelectorAll("[data-page]").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-page]").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.activePage = Number(btn.dataset.page);
      renderSyllabusSheet();
    });
  });

  document.getElementById("trackerSearchInput")?.addEventListener("input", (e) => {
    state.trackerSearch = e.target.value;
    renderSyllabusSheet();
  });

  document.getElementById("trackerStatusFilter")?.addEventListener("change", (e) => {
    state.trackerStatusFilter = e.target.value;
    renderSyllabusSheet();
  });

  document.getElementById("resetPageOverridesBtn")?.addEventListener("click", async () => {
    const page = SYLLABUS_PAGES[state.activePage];
    if (!page) return;
    for (const grp of page.groups) {
      for (const r of grp.rows) {
        delete state.chapterOverrides[r.id];
      }
    }
    renderSyllabusSheet();
    updateAllStatsUI();
    await persistState();
  });

  // Library controls
  document.getElementById("librarySearchInput")?.addEventListener("input", (e) => {
    state.librarySearch = e.target.value;
    renderLibrary();
  });

  document.querySelectorAll("[data-day-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-day-filter]").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.libraryDayFilter = btn.dataset.dayFilter;
      renderLibrary();
    });
  });

  document.getElementById("backToLibraryBtn")?.addEventListener("click", () => {
    state.previewTimetableId = null;
    renderLibrary();
  });

  document.getElementById("previewDownloadPdfBtn")?.addEventListener("click", () => {
    const item = state.library.find(x => x.id === state.previewTimetableId);
    if (item) generateTimetablePdf(item);
  });

  document.getElementById("previewDeleteBtn")?.addEventListener("click", () => {
    if (state.previewTimetableId) {
      deleteTimetableFromLibrary(state.previewTimetableId);
    }
  });

  // Settings Modal
  const settingsModal = document.getElementById("settingsModal");
  const modelSelect = document.getElementById("modelSelect");
  const geminiKeyInput = document.getElementById("geminiKeyInput");

  const openModal = () => {
    if (modelSelect) modelSelect.value = state.model;
    if (geminiKeyInput) geminiKeyInput.value = state.geminiKey;
    showAuthFeedback("");
    settingsModal?.classList.remove("hidden");
  };

  document.getElementById("openSettingsBtn")?.addEventListener("click", openModal);
  document.getElementById("openSettingsBtnMobile")?.addEventListener("click", openModal);
  document.getElementById("closeSettingsBtn")?.addEventListener("click", () => settingsModal?.classList.add("hidden"));

  settingsModal?.addEventListener("click", (e) => {
    if (e.target === settingsModal) settingsModal.classList.add("hidden");
  });

  document.getElementById("saveSettingsBtn")?.addEventListener("click", async () => {
    if (modelSelect) state.model = modelSelect.value;
    if (geminiKeyInput) state.geminiKey = geminiKeyInput.value.trim();
    await persistState();
    settingsModal?.classList.add("hidden");
  });

  document.getElementById("clearChatBtn")?.addEventListener("click", async () => {
    state.messages = [{ ...INITIAL_WELCOME_MESSAGE }];
    state.messagesUpdatedAt = Date.now();
    renderChat();
    await persistState();
    settingsModal?.classList.add("hidden");
  });

  document.getElementById("forceSyncBtn")?.addEventListener("click", async () => {
    await syncPendingChanges();
    showAuthFeedback("Sync completed.", false);
  });

  document.getElementById("emailSignInBtn")?.addEventListener("click", async () => {
    const email = document.getElementById("authEmailInput").value.trim();
    const pass = document.getElementById("authPassInput").value;
    if (!email || !pass) return showAuthFeedback("Enter both email and password.", true);
    try {
      await signInWithEmailAndPassword(auth, email, pass);
      showAuthFeedback("Signed in successfully.", false);
    } catch (err) {
      showAuthFeedback(err.message, true);
    }
  });

  document.getElementById("emailSignUpBtn")?.addEventListener("click", async () => {
    const email = document.getElementById("authEmailInput").value.trim();
    const pass = document.getElementById("authPassInput").value;
    if (!email || pass.length < 6) return showAuthFeedback("Enter a valid email and at least a 6-character password.", true);
    try {
      await createUserWithEmailAndPassword(auth, email, pass);
      showAuthFeedback("Account created and signed in.", false);
    } catch (err) {
      showAuthFeedback(err.message, true);
    }
  });

  document.getElementById("googleSignInBtn")?.addEventListener("click", async () => {
    try {
      await signInWithPopup(auth, new GoogleAuthProvider());
      showAuthFeedback("Google Sign-In successful.", false);
    } catch (err) {
      showAuthFeedback(err.message, true);
    }
  });

  document.getElementById("signOutBtn")?.addEventListener("click", async () => {
    try {
      await signOut(auth);
      showAuthFeedback("Signed out.", false);
    } catch (err) {
      showAuthFeedback(err.message, true);
    }
  });

  // Library Attachment (+) Modal
  const attachModal = document.getElementById("attachModal");
  document.getElementById("attachLibBtn")?.addEventListener("click", () => {
    renderAttachList();
    attachModal?.classList.remove("hidden");
  });
  document.getElementById("closeAttachBtn")?.addEventListener("click", () => attachModal?.classList.add("hidden"));
  attachModal?.addEventListener("click", (e) => {
    if (e.target === attachModal) attachModal.classList.add("hidden");
  });
  document.getElementById("attachSearchInput")?.addEventListener("input", (e) => {
    state.attachSearch = e.target.value;
    renderAttachList();
  });
  document.querySelectorAll("[data-attach-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-attach-filter]").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.attachFilter = btn.dataset.attachFilter;
      renderAttachList();
    });
  });

  // Connectivity listeners
  window.addEventListener("online", () => {
    if (state.user) {
      syncPendingChanges();
    } else {
      setSyncIndicator("local");
    }
  });

  window.addEventListener("offline", () => {
    setSyncIndicator("offline");
  });
}

loadGlobalSettings();
loadLocalState(null);
updateCountdown();
updateAllStatsUI();
renderChat();
bindEvents();
initFirebase();

window.addEventListener("load", () => { if (window.katex) renderChat(); });
