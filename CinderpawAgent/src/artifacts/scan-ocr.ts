/**
 * Scanned PDFs, read on this computer.
 *
 * A scan has no text layer, so the agent used to answer "send me the pages as
 * pictures": a tax notice or an invoice photographed on a phone stopped there.
 * This reads the page images with Datalab's Indra OCR (through ppu-indra-ocr,
 * ONNX Runtime Web and pdfium, all WebAssembly except the canvas): nothing
 * leaves the machine and no model tokens are spent. About 1-3 s a page.
 *
 * LICENCE, read before changing `MODEL`. The code is Apache-2.0/MIT. The weights
 * are Datalab's modified OpenRAIL-M: v1.1 is free for organisations under
 * USD 20M of revenue and under USD 20M of funding, and never for one offering a
 * product that competes with Datalab. v1.2 (24 Nov 2026) lowered the line to
 * USD 5M, so do not move to it without a licence. Notice: THIRD-PARTY-NOTICES.md.
 *
 * The weights (~9 MB) download once, into <profile>/models/indra-ocr-v1.1, the
 * first time a scan arrives. Offline before that, `readScan` says so in words
 * the agent passes on, instead of answering from nothing.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IndraOcrService } from "ppu-indra-ocr/web";
import { cinderpawHome } from "../config.ts";
// Embedded in the compiled engine. Without them ONNX Runtime and pdfium look for
// their WebAssembly next to a node_modules that a user's machine does not have.
import ortMjs from "../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs" with { type: "file" };
import ortWasm from "../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm" with { type: "file" };
import pdfiumWasm from "../../node_modules/@embedpdf/pdfium/dist/pdfium.wasm" with { type: "file" };

const MODEL = "v1.1";
/** Pages read per file. A 200-page scan would hold the turn for minutes. */
export const MAX_SCAN_PAGES = 30;

/** Text found, or why not, phrased to follow "…, and " in a note to the model. */
export type ScanResult = { text: string; pages: number } | { error: string };

let service: Promise<IndraOcrService> | null = null;

/** The base weights, from the profile, downloading the missing ones once. */
async function weights(): Promise<Record<string, ArrayBuffer>> {
  const { BASE_FILES, MODEL_FILES, defaultModelUrl } = await import("ppu-indra-ocr/web");
  const dir = join(cinderpawHome(), "models", `indra-ocr-${MODEL}`);
  mkdirSync(dir, { recursive: true });
  const out: Record<string, ArrayBuffer> = {};
  for (const role of BASE_FILES) {
    const file = join(dir, MODEL_FILES[role]);
    if (!existsSync(file)) {
      // The URL is pinned to one commit of Datalab's repository, so its bytes never change.
      const res = await fetch(defaultModelUrl(role, MODEL));
      if (!res.ok) throw new Error(`download of ${MODEL_FILES[role]} failed: HTTP ${res.status}`);
      writeFileSync(`${file}.part`, new Uint8Array(await res.arrayBuffer()));
      renameSync(`${file}.part`, file); // a half-written file never counts as downloaded
    }
    const bytes = readFileSync(file);
    out[role] = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  }
  return out;
}

async function start(): Promise<IndraOcrService> {
  const ort = await import("onnxruntime-web");
  ort.env.wasm.wasmPaths = { mjs: ortMjs, wasm: ortWasm };
  // ponytail: one thread, ~2.8 s a page; threads need workers inside the compiled engine.
  ort.env.wasm.numThreads = 1;
  process.env.PPU_INDRA_OCR_PDFIUM_WASM ??= pdfiumWasm;
  const { IndraOcrService } = await import("ppu-indra-ocr/web");
  // lm and math off: the language models (12-19 MB each) mostly help handwriting.
  const ocr = new IndraOcrService({ model: MODEL, models: await weights(), lm: false, math: false });
  await ocr.initialize();
  return ocr;
}

/** Text of a scanned PDF. Never throws: one unreadable scan must not cost the message. */
export async function readScan(bytes: Uint8Array): Promise<ScanResult> {
  try {
    const { isPdf } = await import("ppu-indra-ocr/web");
    if (!isPdf(bytes)) return { error: "it could not be opened as a PDF" };
    // ponytail: the reader stays loaded after the first scan; free it on idle if memory matters.
    service ??= start().catch((e) => { service = null; throw e; });
    const ocr = await service;
    const { convertPdf } = await import("ppu-indra-ocr/pdf");
    const pages = await convertPdf(ocr, bytes, { mode: "auto", maxPages: MAX_SCAN_PAGES });
    const text = pages.map((p) => p.markdown ?? "").join("\n\n").trim();
    return text ? { text, pages: pages.length } : { error: "the scan reader found no text on its pages" };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return /fetch|network|ENOTFOUND|ECONNREFUSED|HTTP \d|unable to connect/i.test(why)
      ? { error: "the scan reader needs a one-time 9 MB download and could not reach the internet" }
      : { error: `the scan reader failed (${why.slice(0, 160)})` };
  }
}
