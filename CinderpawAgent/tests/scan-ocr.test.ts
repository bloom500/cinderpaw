/**
 * Scanned PDFs (src/artifacts/scan-ocr.ts).
 *
 * The offline test always runs: a fresh machine with no internet must be told why
 * a scan was not read. The live one downloads Datalab's weights (~9 MB) once
 * into a temp profile, so it is opt-in: CINDERPAW_LIVE_OCR=1 bun test scan-ocr
 */

import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// A profile of its own: the weights must never land in the developer's real one.
process.env.CINDERPAW_HOME = mkdtempSync(join(tmpdir(), "cp-scan-"));
const { readAttachments } = await import("../src/transports/attachments.ts");

/** A valid one-page PDF whose only content is a picture: what a scanner makes. */
async function scannedPdf(lines: string[]): Promise<Uint8Array> {
  const { createCanvas } = await import("@napi-rs/canvas");
  const canvas = createCanvas(1240, 1754);
  const g = canvas.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, 1240, 1754);
  g.fillStyle = "#000";
  g.font = "40px Arial";
  lines.forEach((line, i) => g.fillText(line, 120, 200 + i * 80));
  const { PDFDocument } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const png = await doc.embedPng(canvas.toBuffer("image/png"));
  doc.addPage([595, 842]).drawImage(png, { x: 0, y: 0, width: 595, height: 842 });
  return doc.save();
}

test("offline on a fresh machine, the agent is told why the scan was not read", async () => {
  // Its own process: an empty profile and no reader loaded, as on a machine that never saw a scan.
  const home = mkdtempSync(join(tmpdir(), "cp-scan-fresh-"));
  const pdf = join(home, "somatie.pdf");
  writeFileSync(pdf, await scannedPdf(["Suma datorata: 1.250 lei"]));
  const reader = resolve(import.meta.dir, "../src/transports/attachments.ts");
  const script = `globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
    const { readAttachments } = await import(${JSON.stringify(reader)});
    const bytes = new Uint8Array(await Bun.file(${JSON.stringify(pdf)}).arrayBuffer());
    const out = await readAttachments([{ name: "somatie.pdf", url: "", bytes, contentType: "application/pdf" }]);
    console.log(out.text);`;
  const run = Bun.spawnSync([process.execPath, "-e", script], { env: { ...process.env, CINDERPAW_HOME: home } });
  const text = run.stdout.toString();
  expect(text).toContain("somatie.pdf");
  expect(text).toContain("needs a one-time 9 MB download and could not reach the internet");
  expect(text).toContain("sending the pages as images works");
}, 60_000);

test.skipIf(!process.env.CINDERPAW_LIVE_OCR)("reads a scanned Romanian tax notice", async () => {
  const pdf = await scannedPdf(["Suma datorată: 1.250 lei", "Termen: 10 decembrie 2026"]);
  const out = await readAttachments([{ name: "somatie.pdf", url: "", bytes: pdf, contentType: "application/pdf" }]);
  expect(out.text).toContain("scanned PDF, 1 page");
  expect(out.text).toContain("1.250 lei");
  expect(out.text).toContain("10 decembrie 2026");
}, 180_000);
