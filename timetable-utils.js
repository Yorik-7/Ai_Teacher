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

export function extractTimetableJson(text) {
  const rawText = String(text || "");
  const match = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (!match) return { cleanText: rawText, timetable: null, rawJson: null };

  const jsonCandidate = match[1].trim();
  try {
    const parsed = JSON.parse(jsonCandidate);
    const validated = validateAndNormalizeTimetable(parsed);
    if (!validated) {
      return { cleanText: rawText, timetable: null, rawJson: null };
    }
    const cleanText = rawText.replace(match[0], "").trim();
    return {
      cleanText,
      timetable: validated,
      rawJson: parsed
    };
  } catch (_) {
    return { cleanText: rawText, timetable: null, rawJson: null };
  }
}

export function computeTimetableSignature(tt) {
  if (!tt) return "";
  const key = JSON.stringify({
    title: tt.title,
    dayMode: tt.dayMode || normalizeDayMode(tt.dayType),
    dateLabel: tt.dateLabel,
    slots: tt.slots
  });
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `tt_${(hash >>> 0).toString(36)}`;
}

export function createTimetableRecord(tt, rawJson = null, nowMs = Date.now()) {
  const normalized = validateAndNormalizeTimetable(tt);
  if (!normalized) return null;

  const signature = computeTimetableSignature(normalized);
  const rand = Math.random().toString(36).slice(2, 7);
  const id = `tt_${nowMs}_${rand}`;

  return {
    id,
    signature,
    title: normalized.title,
    dateLabel: normalized.dateLabel,
    dayType: normalized.dayType,
    dayMode: normalized.dayMode,
    slots: normalized.slots,
    coachNote: normalized.coachNote,
    rawJson: rawJson || normalized,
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
      const itemMode = item.dayMode || normalizeDayMode(item.dayType);
      if (filterMode !== "All" && itemMode !== filterMode) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        item.title,
        item.dateLabel,
        item.dayType,
        item.dayMode,
        item.createdAtIso ? new Date(item.createdAtIso).toLocaleDateString("en-IN") : ""
      ].join(" ").toLowerCase();
      return haystack.includes(q);
    });
}
