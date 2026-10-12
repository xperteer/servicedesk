/** CSV-Erzeugung für den Abrechnungsexport (Semikolon, Dezimalkomma, UTF-8 mit BOM für Excel). */

const FORMULA_START = /^[=+\-@\t\r]/;

/** Maskiert ein Feld und entschärft Formel-Injektion (Zellen, die mit = + - @ beginnen). */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (typeof value === "string" && FORMULA_START.test(text)) text = `'${text}`;
  return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function decimal(value: number, digits = 2): string {
  return value.toFixed(digits).replace(".", ",");
}

export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  const lines = [header.map(csvCell).join(";"), ...rows.map((r) => r.map(csvCell).join(";"))];
  return `﻿${lines.join("\r\n")}\r\n`;
}
