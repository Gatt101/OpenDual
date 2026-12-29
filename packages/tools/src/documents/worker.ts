// Reads one document on a thread of its own, so a file made to hang or fill the memory ends this thread and nothing else.
import { parentPort, workerData } from "node:worker_threads";
import { excelText, MAX_TEXT } from "./read-excel.ts";
import { slidesText } from "./read-slides.ts";
import { wordText } from "./read-word.ts";
import { archiveText } from "./read-archive.ts";

async function pdfText(bytes: Uint8Array): Promise<string> {
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(bytes, { useSystemFonts: false, disableFontFace: true, verbosity: 0 });
  const pages: string[] = [];
  let words = 0;
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const { items } = await page.getTextContent();
    const text = items.map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("").replace(/[ \t]+\n/g, "\n").trim();
    words += text.length;
    pages.push(`# Page ${number}\n${text}`);
    page.cleanup();
    if (words > MAX_TEXT) { pages.push(`[the pages after ${number} are left out: the file is too long]`); break; }
  }
  if (!words) return `This PDF has ${pdf.numPages} ${pdf.numPages === 1 ? "page" : "pages"} and no text in it. It is probably a scan, which cannot be read yet.`;
  return pages.join("\n\n");
}

const { bytes, kind } = workerData as { bytes: Uint8Array; kind: string };
const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const read = async () => kind === ".zip" ? archiveText(file) : kind === ".pdf" ? pdfText(bytes) : kind === ".docx" ? wordText(file) : kind === ".xlsx" ? excelText(file) : slidesText(file);
void read().then((text) => { parentPort!.postMessage({ text: text.length > 2 * MAX_TEXT ? `${text.slice(0, 2 * MAX_TEXT)}\n[the rest is left out: the file is too long]` : text }); }, (error: unknown) => {
  const name = error instanceof Error ? error.name : "";
  const plain = error instanceof Error && /^The file (?:is|holds) /.test(error.message);
  parentPort!.postMessage({ problem: name === "PasswordException" ? "The file is locked with a password." : plain ? error.message : "The file is damaged, or is not the kind its name says." });
});
