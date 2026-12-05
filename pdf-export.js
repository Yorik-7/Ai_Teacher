export function generateTimetablePdf(tt) {
  if (!tt || !window.jspdf || !window.jspdf.jsPDF) {
    throw new Error("PDF library is not loaded.");
  }
  const { jsPDF } = window.jspdf;
  const docPdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });

  docPdf.setFillColor(17, 24, 39);
  docPdf.rect(0, 0, 297, 22, "F");
  docPdf.setTextColor(241, 245, 249);
  docPdf.setFont("helvetica", "bold");
  docPdf.setFontSize(14);
  docPdf.text(tt.title || "JEE Main 2027 — Daily 2:2:3 Execution Plan", 12, 10);

  docPdf.setFont("helvetica", "normal");
  docPdf.setFontSize(9);
  docPdf.setTextColor(148, 163, 184);
  docPdf.text(
    `${tt.dateLabel || new Date().toDateString()}  |  Mode: ${tt.dayType || tt.dayMode || "Custom"}  |  Ratio Target: Notes (2) : Analysis (2) : PYQs (3)`,
    12,
    17
  );

  const rows = (tt.slots || []).map(s => [
    s.time || "",
    s.category || "",
    s.task || "",
    s.target || ""
  ]);

  docPdf.autoTable({
    startY: 26,
    margin: { left: 12, right: 12, bottom: 20 },
    head: [["Time Window", "Block Type", "Exact Action & Chapter", "Target / Rule"]],
    body: rows,
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: 8.5,
      cellPadding: 2.6,
      lineColor: [203, 213, 225],
      lineWidth: 0.2,
      textColor: [15, 23, 42]
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [248, 250, 252],
      fontStyle: "bold"
    },
    columnStyles: {
      0: { cellWidth: 38, fontStyle: "bold" },
      1: { cellWidth: 34 },
      2: { cellWidth: 125 },
      3: { cellWidth: 76 }
    },
    didParseCell: (data) => {
      if (data.section === "body" && data.column.index === 1) {
        const val = String(data.cell.raw || "").toLowerCase();
        if (val.includes("note")) data.cell.styles.fillColor = [237, 233, 254];
        else if (val.includes("pyq") || val.includes("question")) data.cell.styles.fillColor = [209, 250, 229];
        else if (val.includes("analysis")) data.cell.styles.fillColor = [254, 243, 199];
        else if (val.includes("exam") || val.includes("class") || val.includes("doubt")) data.cell.styles.fillColor = [254, 226, 226];
        else if (val.includes("break") || val.includes("decomp") || val.includes("rest")) data.cell.styles.fillColor = [224, 242, 254];
      }
    }
  });

  const lastY = docPdf.lastAutoTable?.finalY || 175;
  let coachY = lastY + 7;
  if (coachY > 192) {
    docPdf.addPage("a4", "landscape");
    coachY = 18;
  }

  const coachText = `Coach Rule: ${tt.coachNote || "No passive reading. Timed PYQ sets only. Log every error before sleep."}`;
  const wrappedCoach = docPdf.splitTextToSize(coachText, 273);
  docPdf.setFontSize(8.5);
  docPdf.setTextColor(71, 85, 105);
  docPdf.text(wrappedCoach, 12, coachY);

  const datePart = tt.createdAtIso
    ? tt.createdAtIso.slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const safeTitle = String(tt.title || "Timetable")
    .replace(/[^a-z0-9]+/gi, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 32);

  docPdf.save(`JEE_2027_${safeTitle}_${datePart}.pdf`);
}
