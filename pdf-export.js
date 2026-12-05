export function generateTimetablePdf(tt) {
  const { jsPDF } = window.jspdf;
  const docPdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });

  docPdf.setFillColor(24, 24, 27);
  docPdf.rect(0, 0, 297, 22, "F");
  docPdf.setTextColor(255, 255, 255);
  docPdf.setFont("helvetica", "bold");
  docPdf.setFontSize(14);
  docPdf.text(tt.title || "JEE Main 2027 — Daily 2:2:3 Execution Plan", 12, 10);

  docPdf.setFont("helvetica", "normal");
  docPdf.setFontSize(9);
  docPdf.text(
    `${tt.dateLabel || new Date().toDateString()}  |  Mode: ${tt.dayType || "Custom"}  |  Ratio Target: Notes (2) : Analysis (2) : PYQs (3)`,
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
    margin: { left: 12, right: 12, bottom: 18 },
    head: [["Time Window", "Block Type", "Exact Action & Chapter", "Target / Rule"]],
    body: rows,
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: 8.5,
      cellPadding: 2.6,
      lineColor: [212, 212, 216],
      lineWidth: 0.2,
      textColor: [24, 24, 27]
    },
    headStyles: {
      fillColor: [39, 39, 42],
      textColor: [255, 255, 255],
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
        if (val.includes("note")) data.cell.styles.fillColor = [239, 246, 255];
        else if (val.includes("pyq") || val.includes("question")) data.cell.styles.fillColor = [236, 253, 245];
        else if (val.includes("analysis")) data.cell.styles.fillColor = [254, 243, 199];
        else if (val.includes("exam") || val.includes("class")) data.cell.styles.fillColor = [254, 226, 226];
      }
    }
  });

  const finalY = Math.min(196, (docPdf.lastAutoTable?.finalY || 175) + 6);
  docPdf.setFontSize(8.5);
  docPdf.setTextColor(82, 82, 91);
  docPdf.text(`Coach Rule: ${tt.coachNote || "No passive reading. Timed PYQ sets only. Log every error before 2:30 AM sleep."}`, 12, finalY);

  docPdf.save(`JEE_2027_Timetable_${new Date().toISOString().slice(0, 10)}.pdf`);
}
