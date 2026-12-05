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
  setDoc
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { SYLLABUS_PAGES, BATCH_A_PLANNER } from "./tracker.js";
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

const STORAGE_KEY = "jee_2027_mentor_v6";
const VALID_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.6-flash",
  "gemini-3.8-flash",
  "gemini-3.1-flash-lite",
  "gemini-4-hydrogen",
  "gemini-4-neon"
];

const state = {
  activeTab: "coach",
  activePage: 0,
  model: "gemini-3.5-flash-lite",
  geminiKey: "",
  user: null,
  chapterOverrides: {},
  messages: [
    {
      role: "assistant",
      text: "I have your **Batch A Gandhinagar test calendar** and **3-page Syllabus & PYQ Form** loaded.\n\nTell me whether today is a **Free Day**, an **Exam Day (2–5 PM)**, or a **Doubt Class Day (4–8 PM)**—or tell me what is breaking your focus—and I will build your exact **2:2:3 ratio** schedule (Notes : Paper Analysis : PYQs) with an instant **A4 Landscape PDF**."
    }
  ]
};

function loadLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (VALID_MODELS.includes(parsed.model)) state.model = parsed.model;
    if (typeof parsed.geminiKey === "string") state.geminiKey = parsed.geminiKey;
    if (parsed.chapterOverrides && typeof parsed.chapterOverrides === "object") {
      state.chapterOverrides = parsed.chapterOverrides;
    }
    if (Array.isArray(parsed.messages) && parsed.messages.length > 0) {
      state.messages = parsed.messages;
    }
  } catch (_) {}
}

let db = null;
let auth = null;

async function persistState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      model: state.model,
      geminiKey: state.geminiKey,
      chapterOverrides: state.chapterOverrides,
      messages: state.messages.slice(-40)
    }));
  } catch (_) {}

  if (db && state.user) {
    try {
      await setDoc(doc(db, "users", state.user.uid, "jee_mentor_state", "main"), {
        model: state.model,
        chapterOverrides: state.chapterOverrides,
        messages: state.messages.slice(-40),
        updatedAt: Date.now()
      }, { merge: true });
    } catch (err) {
      console.warn("Firestore sync deferred:", err);
    }
  }
}

function updateCountdown() {
  const target = new Date("2027-01-20T09:00:00+05:30");
  const now = new Date();
  const days = Math.max(0, Math.ceil((target - now) / (1000 * 60 * 60 * 24)));
  document.getElementById("countdownTag").textContent = `${days}d to 20 Jan 2027`;
}

function getTrackerStats() {
  let total = 0, notesDone = 0, fcDone = 0, pyqDone = 0;
  const pendingHighWt = [];
  const pyqProgressNotes = [];

  for (const page of SYLLABUS_PAGES) {
    for (const grp of page.groups) {
      for (const row of grp.rows) {
        total++;
        const ov = state.chapterOverrides[row.id] || {};
        const hasNotes = ov.notes !== undefined ? Boolean(ov.notes) : Boolean(row.notes);
        const hasFc = ov.fc !== undefined ? Boolean(ov.fc) : Boolean(row.fc);
        const pyqVal = ov.pyq !== undefined ? String(ov.pyq).trim() : String(row.pyq || "").trim();

        if (hasNotes) notesDone++;
        if (hasFc) fcDone++;
        if (pyqVal) {
          pyqDone++;
          pyqProgressNotes.push(`${row.name} (${page.subject}): ${pyqVal}`);
        }
        if ((!hasNotes || !pyqVal) && row.wt.includes("1.")) {
          pendingHighWt.push(
            `${row.name} (${page.subject}, ${row.wt}, notes:${hasNotes ? "done" : "pending"}, fc:${hasFc ? "done" : "pending"}, pyq:${pyqVal || "pending"})`
          );
        }
      }
    }
  }
  return {
    total,
    notesDone,
    fcDone,
    pyqDone,
    pendingHighWt: pendingHighWt.slice(0, 16),
    pyqProgressNotes: pyqProgressNotes.slice(0, 20)
  };
}

function updateProgressSummaryBar() {
  const s = getTrackerStats();
  document.getElementById("progressSummaryBar").textContent =
    `Tracker: ${s.notesDone}/${s.total} Notes · ${s.fcDone}/${s.total} Cards · ${s.pyqDone}/${s.total} PYQs · Ratio 2:2:3`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderMarkdown(rawText) {
  let text = String(rawText || "").replace(/\r\n/g, "\n");
  const codeBlocks = [];
  text = text.replace(/```([\w-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code>${escapeHtml(code.trimEnd())}</code></pre>`);
    return `@@CODEBLOCK_${idx}@@`;
  });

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
    h = h.replace(/\$\$([^$]+)\$\$/g, "<code>$1</code>");
    h = h.replace(/\$([^$]+)\$/g, "<code>$1</code>");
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

    if (/^@@CODEBLOCK_\d+@@$/.test(trimmed)) {
      closeLists();
      out.push(trimmed);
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
  codeBlocks.forEach((blk, i) => {
    finalHtml = finalHtml.replace(`@@CODEBLOCK_${i}@@`, blk);
  });
  return finalHtml;
}

const chatMessagesEl = document.getElementById("chatMessages");

function scrollChatToBottom() {
  requestAnimationFrame(() => {
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
  });
}

const chatObserver = new MutationObserver(() => scrollChatToBottom());
chatObserver.observe(chatMessagesEl, { childList: true, subtree: true });

function renderChat() {
  chatMessagesEl.innerHTML = "";
  state.messages.forEach((m) => {
    const div = document.createElement("div");
    div.className = `msg ${m.role}`;
    if (m.role === "user") {
      div.textContent = m.text;
    } else {
      div.innerHTML = renderMarkdown(m.text);
      if (m.timetable && Array.isArray(m.timetable.slots)) {
        const card = document.createElement("div");
        card.className = "tt-card";
        card.innerHTML = `
          <div class="tt-card-head">
            <span class="tt-card-title">${escapeHtml(m.timetable.title || "Daily 2:2:3 Timetable")} (${escapeHtml(m.timetable.dayType || "")})</span>
            <button type="button" class="tt-pdf-btn">Download A4 Landscape PDF</button>
          </div>
          <div style="font-size:0.78rem;color:var(--text-secondary);">
            ${m.timetable.slots.length} scheduled blocks · Click to export horizontal A4 sheet
          </div>
        `;
        card.querySelector(".tt-pdf-btn").addEventListener("click", () => generateTimetablePdf(m.timetable));
        div.appendChild(card);
      }
    }
    chatMessagesEl.appendChild(div);
  });
  scrollChatToBottom();
}

function extractTimetableJson(text) {
  const match = text.match(/```json\s*([\s\S]*?)```/i);
  if (!match) return { cleanText: text, timetable: null };
  try {
    const parsed = JSON.parse(match[1].trim());
    const tt = parsed.timetable || (Array.isArray(parsed.slots) ? parsed : null);
    const cleanText = text.replace(match[0], "").trim();
    return { cleanText, timetable: tt };
  } catch (_) {
    return { cleanText: text, timetable: null };
  }
}

async function callGeminiMentor(userPrompt) {
  const stats = getTrackerStats();
  const todayStr = new Date().toLocaleDateString("en-IN", {
    weekday: "long", year: "numeric", month: "short", day: "numeric"
  });

  const systemInstruction = `You are Yorik's strict, grounded, high-accountability JEE Main 2027 & Class 12 Boards Study Companion.
Today's date: ${todayStr}. JEE Main target: January 20, 2027.
Sleep routine: Sleeps at 3:00 AM, wakes at 9:00 AM.
Core daily work ratio: 2 : 2 : 3 (Notes Revision : Paper Analysis : Question Solving/PYQs, where Question Solving gets the largest 3-part share).
Three day modes:
1. Full Free Day (~13.5h net study)
2. Exam Day (2:00 PM - 5:00 PM exam; MUST include a 5:00 PM - 6:30 PM decompression & light snack break so post-exam exhaustion doesn't ruin the night)
3. Doubt Class Day (4:00 PM - 8:00 PM coaching)

Current Syllabus & PYQ Form Snapshot:
- Notes completed: ${stats.notesDone}/${stats.total} chapters
- Flashcards completed: ${stats.fcDone}/${stats.total} chapters
- PYQ / Done entries recorded: ${stats.pyqDone}/${stats.total} chapters
- Recorded PYQ / Done values: ${stats.pyqProgressNotes.join("; ") || "None entered yet"}
- High-weightage pending chapters: ${stats.pendingHighWt.join("; ")}

Coaching Test Calendar:
${BATCH_A_PLANNER}

Rules:
- Be direct, practical, and firm—call out procrastination, passive reading, or unfocused drifting without sugarcoating, and give concrete 45-minute sprint blocks when he feels unfocused.
- Whenever the user asks for a timetable, daily plan, or schedule for today/tomorrow, include a fenced \`\`\`json code block at the end of your reply with this exact schema so the app renders an A4 Landscape PDF button:
\`\`\`json
{
  "title": "JEE 2027 Daily Sprint Plan",
  "dateLabel": "${todayStr}",
  "dayType": "Free Day | Exam Day (2-5 PM) | Doubt Class (4-8 PM)",
  "coachNote": "One crisp strict rule for today",
  "slots": [
    { "time": "09:30 - 12:30", "category": "Notes Revision", "task": "Specific chapter + active recall", "target": "Target outcome" }
  ]
}
\`\`\`
- Keep all slot descriptions concise so the entire table fits cleanly on a single horizontal A4 landscape page.`;

  const contents = state.messages.slice(-10).map(m => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.text }]
  }));
  contents.push({ role: "user", parts: [{ text: userPrompt }] });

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
      body.generationConfig = { temperature: 0.6 };
    }

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!res.ok) {
        const errTxt = await res.text();
        lastErr = `Model ${modelName} HTTP ${res.status}: ${errTxt.slice(0, 140)}`;
        continue;
      }
      const data = await res.json();
      const replyText = data?.candidates?.[0]?.content?.parts?.map(p => p.text).join("") || "";
      if (replyText) return replyText;
    } catch (err) {
      lastErr = err.message;
    }
  }
  throw new Error(lastErr || "Unable to reach Gemini endpoint. Open Settings (top right) and verify your Gemini API key.");
}

async function handleSendPrompt(promptText) {
  const text = promptText.trim();
  if (!text) return;

  state.messages.push({ role: "user", text });
  renderChat();

  const typingDiv = document.createElement("div");
  typingDiv.className = "msg assistant";
  typingDiv.textContent = "Thinking...";
  chatMessagesEl.appendChild(typingDiv);
  scrollChatToBottom();

  const sendBtn = document.getElementById("sendBtn");
  sendBtn.disabled = true;

  try {
    const rawReply = await callGeminiMentor(text);
    const { cleanText, timetable } = extractTimetableJson(rawReply);
    state.messages.push({ role: "assistant", text: cleanText || rawReply, timetable });
  } catch (err) {
    state.messages.push({
      role: "assistant",
      text: `**Connection Notice:** ${err.message}\n\nClick the **status pill in the top-right corner** and paste your Gemini API key.`
    });
  } finally {
    sendBtn.disabled = false;
    renderChat();
    await persistState();
  }
}

function renderSyllabusSheet() {
  const page = SYLLABUS_PAGES[state.activePage];
  const sheet = document.getElementById("syllabusSheet");
  if (!page || !sheet) return;

  let html = `
    <div class="sheet-header">
      <h2>${page.subject} — JEE Main 2027 Syllabus &amp; PYQ Form</h2>
      <span>${page.subtitle}</span>
    </div>
    <table class="syl-table">
      <thead>
        <tr>
          <th>Chapter Name</th>
          <th style="width:105px;">2027 Exp. Wt.</th>
          <th class="chk-cell">Notes</th>
          <th class="chk-cell">Flashcards</th>
          <th class="pyq-cell">PYQ / Done</th>
        </tr>
      </thead>
      <tbody>
  `;

  for (const grp of page.groups) {
    html += `<tr class="syl-group-row"><td colspan="5">${grp.title}</td></tr>`;
    for (const r of grp.rows) {
      const ov = state.chapterOverrides[r.id] || {};
      const notes = ov.notes !== undefined ? ov.notes : r.notes;
      const fc = ov.fc !== undefined ? ov.fc : r.fc;
      const pyq = ov.pyq !== undefined ? ov.pyq : r.pyq;
      html += `
        <tr>
          <td>${escapeHtml(r.name)}</td>
          <td>${escapeHtml(r.wt)}</td>
          <td class="chk-cell"><input type="checkbox" class="form-check" data-row-id="${r.id}" data-field="notes" ${notes ? "checked" : ""} /></td>
          <td class="chk-cell"><input type="checkbox" class="form-check" data-row-id="${r.id}" data-field="fc" ${fc ? "checked" : ""} /></td>
          <td class="pyq-cell"><input type="text" class="pyq-input" data-row-id="${r.id}" data-field="pyq" value="${escapeHtml(pyq)}" placeholder="2024 / 45" /></td>
        </tr>
      `;
    }
  }
  html += `</tbody></table>`;
  sheet.innerHTML = html;

  sheet.querySelectorAll("input.form-check").forEach(chk => {
    chk.addEventListener("change", async () => {
      const rowId = chk.dataset.rowId;
      const field = chk.dataset.field;
      state.chapterOverrides[rowId] = {
        ...(state.chapterOverrides[rowId] || {}),
        [field]: chk.checked
      };
      updateProgressSummaryBar();
      await persistState();
    });
  });

  sheet.querySelectorAll("input.pyq-input").forEach(inp => {
    inp.addEventListener("change", async () => {
      const rowId = inp.dataset.rowId;
      state.chapterOverrides[rowId] = {
        ...(state.chapterOverrides[rowId] || {}),
        pyq: inp.value.trim()
      };
      updateProgressSummaryBar();
      await persistState();
    });
  });
}

async function initFirebase() {
  const dot = document.getElementById("syncDot");
  const label = document.getElementById("syncLabel");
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
        dot.className = "status-dot online";
        label.textContent = displayId;
        authBox.innerHTML = `Signed in permanently as <strong>${escapeHtml(displayId)}</strong> (Project: <code>jee-cards</code>)`;
        formFields.classList.add("hidden");
        signedInActions.classList.remove("hidden");

        try {
          const snap = await getDoc(doc(db, "users", user.uid, "jee_mentor_state", "main"));
          if (snap.exists()) {
            const cloud = snap.data();
            if (cloud.chapterOverrides) state.chapterOverrides = cloud.chapterOverrides;
            if (Array.isArray(cloud.messages) && cloud.messages.length > 0) state.messages = cloud.messages;
            renderChat();
            updateProgressSummaryBar();
            if (state.activeTab === "tracker") renderSyllabusSheet();
          }
        } catch (syncErr) {
          console.warn("Initial cloud pull:", syncErr);
        }
      } else {
        dot.className = "status-dot";
        label.textContent = "Sign In (Sync)";
        authBox.textContent = "Not signed in. Sign in once below to sync your progress & chat across devices.";
        formFields.classList.remove("hidden");
        signedInActions.classList.add("hidden");
      }
    });
  } catch (err) {
    dot.className = "status-dot error";
    label.textContent = "Offline Mode";
    authBox.textContent = `Firebase init note: ${err.message}`;
  }
}

function bindEvents() {
  const navCoachBtn = document.getElementById("navCoachBtn");
  const navTrackerBtn = document.getElementById("navTrackerBtn");
  const coachView = document.getElementById("coachView");
  const trackerView = document.getElementById("trackerView");

  navCoachBtn.addEventListener("click", () => {
    state.activeTab = "coach";
    navCoachBtn.classList.add("active");
    navTrackerBtn.classList.remove("active");
    coachView.classList.remove("hidden");
    trackerView.classList.add("hidden");
    scrollChatToBottom();
  });

  navTrackerBtn.addEventListener("click", () => {
    state.activeTab = "tracker";
    navTrackerBtn.classList.add("active");
    navCoachBtn.classList.remove("active");
    trackerView.classList.remove("hidden");
    coachView.classList.add("hidden");
    renderSyllabusSheet();
  });

  document.querySelectorAll(".quick-chip").forEach(btn => {
    btn.addEventListener("click", () => handleSendPrompt(btn.dataset.prompt));
  });

  const chatForm = document.getElementById("chatForm");
  const chatInput = document.getElementById("chatInput");
  chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const val = chatInput.value;
    chatInput.value = "";
    handleSendPrompt(val);
  });

  chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      chatForm.dispatchEvent(new Event("submit"));
    }
  });

  document.querySelectorAll("[data-page]").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-page]").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.activePage = Number(btn.dataset.page);
      renderSyllabusSheet();
    });
  });

  document.getElementById("resetPageOverridesBtn").addEventListener("click", async () => {
    const page = SYLLABUS_PAGES[state.activePage];
    for (const grp of page.groups) {
      for (const r of grp.rows) {
        delete state.chapterOverrides[r.id];
      }
    }
    renderSyllabusSheet();
    updateProgressSummaryBar();
    await persistState();
  });

  const settingsModal = document.getElementById("settingsModal");
  const modelSelect = document.getElementById("modelSelect");
  const geminiKeyInput = document.getElementById("geminiKeyInput");

  document.getElementById("openSettingsBtn").addEventListener("click", () => {
    modelSelect.value = state.model;
    geminiKeyInput.value = state.geminiKey;
    settingsModal.classList.remove("hidden");
  });

  settingsModal.addEventListener("click", (e) => {
    if (e.target === settingsModal) settingsModal.classList.add("hidden");
  });

  document.getElementById("saveSettingsBtn").addEventListener("click", async () => {
    state.model = modelSelect.value;
    state.geminiKey = geminiKeyInput.value.trim();
    await persistState();
    settingsModal.classList.add("hidden");
  });

  document.getElementById("clearChatBtn").addEventListener("click", async () => {
    state.messages = [state.messages[0]];
    renderChat();
    await persistState();
    settingsModal.classList.add("hidden");
  });

  document.getElementById("emailSignInBtn").addEventListener("click", async () => {
    const email = document.getElementById("authEmailInput").value.trim();
    const pass = document.getElementById("authPassInput").value;
    if (!email || !pass) return alert("Enter email and password.");
    try {
      await signInWithEmailAndPassword(auth, email, pass);
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById("emailSignUpBtn").addEventListener("click", async () => {
    const email = document.getElementById("authEmailInput").value.trim();
    const pass = document.getElementById("authPassInput").value;
    if (!email || pass.length < 6) return alert("Enter a valid email and at least 6-character password.");
    try {
      await createUserWithEmailAndPassword(auth, email, pass);
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById("googleSignInBtn").addEventListener("click", async () => {
    try {
      await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById("signOutBtn").addEventListener("click", async () => {
    try {
      await signOut(auth);
    } catch (err) {
      alert(err.message);
    }
  });
}

loadLocalState();
updateCountdown();
updateProgressSummaryBar();
renderChat();
bindEvents();
initFirebase();
