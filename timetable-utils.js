function safeParseAiJson(rawStr) {
  const s = String(rawStr || "").trim();
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch (_) {}

  // Repair common LLM JSON issues: trailing commas + unescaped LaTeX backslashes
  let repaired = s.replace(/,\s*([}\]])/g, "$1");
  // Escape single backslashes that are not valid JSON escapes (e.g. \Omega, \cdot, \sqrt, \left, \alpha)
  repaired = repaired.replace(/\\(?!["\\\/bfnrtu])/g, "\\\\");
  // Also repair common LaTeX commands starting with f, t, r, b, n (e.g. \frac, \text, \times, \theta, \right, \beta, \nu)
  repaired = repaired.replace(/\\(frac|text|times|theta|tau|right|rho|beta|bar|binom|nabla|nu|neq|notsubset)/g, "\\\\$1");

  try {
    return JSON.parse(repaired);
  } catch (_) {
    return null;
  }
}

export function normalizeDayMode(rawDayType) {
  const s = String(rawDayType || "").toLowerCase();
  if (s.includes("exam")) return "Exam Day";
  if (s.includes("doubt")) return "Doubt Class Day";
  if (s.includes("free")) return "Free Day";
  return "Free Day";
}

export function validateAndNormalizeTimetable(raw) {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw.timetable && typeof raw.timetable === "object" ? raw.timetable : raw;

  if (!Array.isArray(candidate.slots) || candidate.slots.length === 0) {
    return null;
  }

  const normalizedSlots = candidate.slots
    .filter(s => s && typeof s === "object")
    .map(s => ({
      time: String(s.time || "").trim(),
      category: String(s.category || "Study").trim(),
      task: String(s.task || "").trim(),
      target: String(s.target || "").trim()
    }))
    .filter(s => s.time || s.task);

  if (normalizedSlots.length === 0) {
    return null;
  }

  const dayTypeRaw = String(candidate.dayType || "Free Day").trim();
  const dayMode = normalizeDayMode(dayTypeRaw);

  return {
    kind: "timetable",
    title: String(candidate.title || "JEE 2027 Daily Sprint Plan").trim(),
    dateLabel: String(candidate.dateLabel || new Date().toLocaleDateString("en-IN", {
      weekday: "long", year: "numeric", month: "short", day: "numeric"
    })).trim(),
    dayType: dayTypeRaw || dayMode,
    dayMode,
    coachNote: String(candidate.coachNote || candidate.coachInstruction || "No passive reading. Timed PYQ sets only. Log every error before sleep.").trim(),
    slots: normalizedSlots
  };
}

export function validateAndNormalizeQuiz(raw) {
  if (!raw || typeof raw !== "object") return null;
  const kind = String(raw.kind || raw.type || "").toLowerCase();
  if (kind !== "quiz" && kind !== "test" && !Array.isArray(raw.questions)) return null;
  if (!Array.isArray(raw.questions) || raw.questions.length === 0) return null;

  const questions = raw.questions
    .filter(q => q && typeof q === "object" && (q.question || q.q || q.prompt))
    .map((q, idx) => {
      const qText = String(q.question || q.q || q.prompt).trim();
      const options = Array.isArray(q.options) ? q.options.map(o => String(o)) : [];
      let correctIndex = 0;
      const rawAns = q.correctIndex ?? q.answerIndex ?? q.correct ?? q.answer;
      if (typeof rawAns === "number" && Number.isInteger(rawAns)) {
        correctIndex = rawAns;
      } else if (typeof rawAns === "string") {
        const trimmed = rawAns.trim().toUpperCase();
        const letterIdx = ["A", "B", "C", "D", "E"].indexOf(trimmed);
        if (letterIdx !== -1) correctIndex = letterIdx;
        else if (/^\d+$/.test(trimmed)) correctIndex = Number(trimmed);
        else {
          const matchIdx = options.findIndex(o => o.trim().toLowerCase() === rawAns.trim().toLowerCase());
          if (matchIdx !== -1) correctIndex = matchIdx;
        }
      }
      if (Number.isNaN(correctIndex) || correctIndex < 0 || correctIndex >= options.length) {
        correctIndex = 0;
      }
      return {
        id: String(q.id || `q_${idx + 1}`),
        question: qText,
        options,
        correctIndex,
        explanation: String(q.explanation || q.reason || q.solution || q.rationale || "Review the core concept and formula.").trim(),
        topic: String(q.topic || raw.topic || "").trim()
      };
    })
    .filter(q => q.question && q.options.length >= 2);

  if (questions.length === 0) return null;

  return {
    kind: "quiz",
    title: String(raw.title || "JEE 2027 Practice Test").trim(),
    subject: String(raw.subject || "Mixed").trim(),
    topic: String(raw.topic || "").trim(),
    durationMinutes: Math.max(1, Number(raw.durationMinutes) || questions.length * 3),
    dateLabel: String(raw.dateLabel || new Date().toLocaleDateString("en-IN", {
      weekday: "long", year: "numeric", month: "short", day: "numeric"
    })).trim(),
    coachNote: String(raw.coachNote || "Attempt under strict time pressure. Review every wrong or guessed question.").trim(),
    questions
  };
}

export function validateAndNormalizeChecklist(raw) {
  if (!raw || typeof raw !== "object") return null;
  const kind = String(raw.kind || raw.type || "").toLowerCase();
  if (kind !== "checklist" && !Array.isArray(raw.sections)) return null;
  if (!Array.isArray(raw.sections) || raw.sections.length === 0) return null;

  const sections = raw.sections
    .filter(sec => sec && typeof sec === "object" && Array.isArray(sec.items))
    .map((sec, sIdx) => ({
      heading: String(sec.heading || sec.title || `Section ${sIdx + 1}`).trim(),
      items: sec.items
        .filter(it => it && (typeof it === "string" || typeof it === "object"))
        .map((it, iIdx) => {
          if (typeof it === "string") {
            return { id: `chk_${sIdx}_${iIdx}`, text: it.trim(), tag: "", target: "" };
          }
          return {
            id: String(it.id || `chk_${sIdx}_${iIdx}`),
            text: String(it.text || it.label || it.task || "").trim(),
            tag: String(it.tag || it.priority || "").trim(),
            target: String(it.target || "").trim()
          };
        })
        .filter(it => it.text)
    }))
    .filter(sec => sec.items.length > 0);

  if (sections.length === 0) return null;

  return {
    kind: "checklist",
    title: String(raw.title || "JEE 2027 Interactive Checklist").trim(),
    subject: String(raw.subject || "General").trim(),
    dateLabel: String(raw.dateLabel || new Date().toLocaleDateString("en-IN", {
      weekday: "long", year: "numeric", month: "short", day: "numeric"
    })).trim(),
    coachNote: String(raw.coachNote || "Do not tick an item until you can solve its PYQs without looking at notes.").trim(),
    sections
  };
}

export function extractTimetableJson(text) {
  const res = extractArtifactFromReply(text);
  if (res.artifact && res.artifact.kind === "timetable") {
    return { cleanText: res.cleanText, timetable: res.artifact, rawJson: res.rawJson };
  }
  return { cleanText: String(text || ""), timetable: null, rawJson: null };
}

export function extractArtifactFromReply(text) {
  const rawText = String(text || "");

  // 0. Priority: Custom unambiguous wrapper <<<JEE_ARTIFACT:json|html>>> ... <<<END_JEE_ARTIFACT>>>
  const customMatch = rawText.match(/<<<JEE_ARTIFACT(?::(json|html))?>>>([\s\S]*?)<<<END_JEE_ARTIFACT>>>/i);
  if (customMatch) {
    const kindHint = (customMatch[1] || "").toLowerCase();
    const body = (customMatch[2] || "").trim();
    const cleanText = rawText.replace(customMatch[0], "").trim();

    if (kindHint === "html" || /^(?:<!doctype\s+html|<html|<div|<style|<section)/i.test(body)) {
      const titleMatch = body.match(/<title>([^<]+)<\/title>/i) || body.match(/<h1[^>]*>([^<]+)<\/h1>/i);
      const title = titleMatch ? titleMatch[1].trim() : "Custom Interactive Study Page";
      return {
        cleanText,
        artifact: {
          kind: "html",
          title,
          dateLabel: new Date().toLocaleDateString("en-IN", {
            weekday: "long", year: "numeric", month: "short", day: "numeric"
          }),
          coachNote: "Interactive HTML artifact generated by your JEE Mentor.",
          html: body
        },
        rawJson: null
      };
    }

    const parsed = safeParseAiJson(body);
    if (parsed) {
      const tt = validateAndNormalizeTimetable(parsed);
      if (tt) return { cleanText, artifact: tt, rawJson: parsed };
      const quiz = validateAndNormalizeQuiz(parsed);
      if (quiz) return { cleanText, artifact: quiz, rawJson: parsed };
      const chk = validateAndNormalizeChecklist(parsed);
      if (chk) return { cleanText, artifact: chk, rawJson: parsed };
      if (String(parsed.kind || "").toLowerCase() === "html" && typeof parsed.html === "string" && parsed.html.trim()) {
        return {
          cleanText,
          artifact: {
            kind: "html",
            title: String(parsed.title || "Interactive Study Tool").trim(),
            dateLabel: String(parsed.dateLabel || new Date().toLocaleDateString("en-IN", {
              weekday: "long", year: "numeric", month: "short", day: "numeric"
            })).trim(),
            coachNote: String(parsed.coachNote || "").trim(),
            html: parsed.html
          },
          rawJson: parsed
        };
      }
    }
  }

  const blocks = [...rawText.matchAll(/```([a-zA-Z0-9_-]*)\s*([\s\S]*?)```/g)];

  // 1. Scan all fenced blocks for a valid JSON artifact (timetable, quiz, checklist, or html-in-json)
  for (const m of blocks) {
    const lang = (m[1] || "").toLowerCase();
    const body = (m[2] || "").trim();
    if (lang === "html") continue;
    if (!body.startsWith("{")) continue;

    const parsed = safeParseAiJson(body);
    if (!parsed) continue;

    const cleanText = rawText.replace(m[0], "").trim();
    const tt = validateAndNormalizeTimetable(parsed);
    if (tt) return { cleanText, artifact: tt, rawJson: parsed };

    const quiz = validateAndNormalizeQuiz(parsed);
    if (quiz) return { cleanText, artifact: quiz, rawJson: parsed };

    const chk = validateAndNormalizeChecklist(parsed);
    if (chk) return { cleanText, artifact: chk, rawJson: parsed };

    if (String(parsed.kind || "").toLowerCase() === "html" && typeof parsed.html === "string" && parsed.html.trim()) {
      return {
        cleanText,
        artifact: {
          kind: "html",
          title: String(parsed.title || "Interactive Study Tool").trim(),
          dateLabel: String(parsed.dateLabel || new Date().toLocaleDateString("en-IN", {
            weekday: "long", year: "numeric", month: "short", day: "numeric"
          })).trim(),
          coachNote: String(parsed.coachNote || "").trim(),
          html: parsed.html
        },
        rawJson: parsed
      };
    }
  }

  // 2. Scan all fenced blocks for HTML
  for (const m of blocks) {
    const lang = (m[1] || "").toLowerCase();
    const body = (m[2] || "").trim();
    const looksLikeHtml = lang === "html" || /^(?:<!doctype\s+html|<html|<div|<style|<section)/i.test(body);
    if (!looksLikeHtml || body.length <= 20) continue;

    const titleMatch = body.match(/<title>([^<]+)<\/title>/i) || body.match(/<h1[^>]*>([^<]+)<\/h1>/i);
    const title = titleMatch ? titleMatch[1].trim() : "Custom Interactive Study Page";
    const cleanText = rawText.replace(m[0], "").trim();
    return {
      cleanText,
      artifact: {
        kind: "html",
        title,
        dateLabel: new Date().toLocaleDateString("en-IN", {
          weekday: "long", year: "numeric", month: "short", day: "numeric"
        }),
        coachNote: "Interactive HTML artifact generated by your JEE Mentor.",
        html: body
      },
      rawJson: null
    };
  }

  // 3. Handle unclosed ```html block (if response hit token limit)
  const unclosedHtml = rawText.match(/```html\s*((?:<!doctype\s+html|<html)[\s\S]+)$/i);
  if (unclosedHtml && unclosedHtml[1].trim().length > 40) {
    const body = unclosedHtml[1].trim();
    const titleMatch = body.match(/<title>([^<]+)<\/title>/i) || body.match(/<h1[^>]*>([^<]+)<\/h1>/i);
    const title = titleMatch ? titleMatch[1].trim() : "Custom Interactive Study Page";
    const cleanText = rawText.replace(unclosedHtml[0], "").trim();
    return {
      cleanText,
      artifact: {
        kind: "html",
        title,
        dateLabel: new Date().toLocaleDateString("en-IN", {
          weekday: "long", year: "numeric", month: "short", day: "numeric"
        }),
        coachNote: "Interactive HTML artifact generated by your JEE Mentor.",
        html: body
      },
      rawJson: null
    };
  }

  return { cleanText: rawText, artifact: null, rawJson: null };
}

export function computeTimetableSignature(artifact) {
  if (!artifact) return "";
  const key = JSON.stringify({
    kind: artifact.kind || "timetable",
    title: artifact.title,
    dateLabel: artifact.dateLabel,
    slots: artifact.slots,
    questions: artifact.questions,
    sections: artifact.sections,
    html: artifact.html ? artifact.html.slice(0, 400) : undefined
  });
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `art_${(hash >>> 0).toString(36)}`;
}

export function createTimetableRecord(artifact, rawJson = null, nowMs = Date.now()) {
  if (!artifact || typeof artifact !== "object") return null;
  const kind = artifact.kind || (Array.isArray(artifact.slots) ? "timetable" : null);
  if (!kind) return null;

  let normalized = artifact;
  if (kind === "timetable") normalized = validateAndNormalizeTimetable(artifact);
  else if (kind === "quiz") normalized = validateAndNormalizeQuiz(artifact);
  else if (kind === "checklist") normalized = validateAndNormalizeChecklist(artifact);

  if (!normalized) return null;

  const signature = computeTimetableSignature(normalized);
  const rand = Math.random().toString(36).slice(2, 7);
  const id = `${kind === "timetable" ? "tt" : kind}_${nowMs}_${rand}`;

  return {
    id,
    signature,
    ...normalized,
    rawJson: rawJson || normalized,
    userState: {}, // stores checked items / quiz answers persistently
    createdAt: nowMs,
    createdAtIso: new Date(nowMs).toISOString()
  };
}

export function filterAndSearchTimetables(list = [], { query = "", dayType = "All" } = {}) {
  const q = String(query || "").trim().toLowerCase();
  const filterMode = String(dayType || "All");

  return [...(Array.isArray(list) ? list : [])]
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .filter(item => {
      if (!item) return false;
      const kind = item.kind || "timetable";

      if (filterMode === "Quizzes") {
        if (kind !== "quiz") return false;
      } else if (filterMode === "Checklists") {
        if (kind !== "checklist") return false;
      } else if (filterMode === "Interactive HTML") {
        if (kind !== "html") return false;
      } else if (filterMode !== "All") {
        // Day mode filter ("Free Day", "Exam Day", "Doubt Class Day")
        if (kind !== "timetable") return false;
        const itemMode = item.dayMode || normalizeDayMode(item.dayType);
        if (itemMode !== filterMode) return false;
      }

      if (!q) return true;
      const haystack = [
        item.title,
        item.dateLabel,
        item.dayType,
        item.dayMode,
        item.subject,
        item.topic,
        kind,
        item.createdAtIso ? new Date(item.createdAtIso).toLocaleDateString("en-IN") : ""
      ].join(" ").toLowerCase();
      return haystack.includes(q);
    });
}
