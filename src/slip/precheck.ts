import path from "node:path";
import { fileURLToPath } from "node:url";
import jpeg from "jpeg-js";
import jsQRModule from "jsqr";
import { PNG } from "pngjs";
import { createWorker, OEM, type Worker } from "tesseract.js";

/**
 * Free first look at a slip, before a person approves it: reads the QR printed on Thai bank slips
 * (transaction reference + sending bank, with its checksum) and reads the text with OCR to look for
 * the amount and the names. It never approves anything: it only tells staff what to look at, and the
 * transaction reference lets the gateway refuse a slip already used for another payment.
 */

// jsqr is CommonJS: depending on the loader the function is the module itself or its default export.
const jsQR = ((jsQRModule as unknown as { default?: unknown }).default ?? jsQRModule) as unknown as (
  data: Uint8ClampedArray, width: number, height: number, opts?: { inversionAttempts?: "attemptBoth" },
) => { data: string } | null;

export const BANKS: Record<string, string> = {
  "002": "กรุงเทพ", "004": "กสิกรไทย", "006": "กรุงไทย", "011": "ทีทีบี", "014": "ไทยพาณิชย์", "022": "ซีไอเอ็มบี",
  "024": "ยูโอบี", "025": "กรุงศรี", "030": "ออมสิน", "033": "ธอส.", "034": "ธ.ก.ส.", "065": "ธนชาต", "066": "อิสลาม",
  "067": "ทิสโก้", "069": "เกียรตินาคินภัทร", "070": "ไอซีบีซี", "071": "ไทยเครดิต", "073": "แลนด์ แอนด์ เฮ้าส์", "098": "SME D Bank",
};

function crc16(s: string): string {
  let c = 0xffff;
  for (const ch of Buffer.from(s, "ascii")) {
    c ^= ch << 8;
    for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c.toString(16).toUpperCase().padStart(4, "0");
}

function readTlv(s: string): Map<string, string> | null {
  const out = new Map<string, string>();
  let i = 0;
  while (i < s.length) {
    if (i + 4 > s.length) return null;
    const tag = s.slice(i, i + 2);
    const len = Number(s.slice(i + 2, i + 4));
    if (!Number.isInteger(len) || i + 4 + len > s.length) return null;
    out.set(tag, s.slice(i + 4, i + 4 + len));
    i += 4 + len;
  }
  return out;
}

export interface SlipQr {
  transRef: string;
  bankCode: string | null;
  bankName: string | null;
}

/**
 * Parses the "mini QR" on a Thai bank transfer slip: tag 00 holds 01 (API id), 02 (sending bank)
 * and 03 (transaction reference); 51 is the country; 91 a CRC16 over everything before its value.
 */
export function parseSlipQr(payload: string): SlipQr | null {
  const p = payload.trim();
  const at = p.lastIndexOf("9104");
  if (at < 0 || at + 8 !== p.length) return null;
  if (crc16(p.slice(0, at + 4)) !== p.slice(at + 4).toUpperCase()) return null;
  const top = readTlv(p.slice(0, at));
  const inner = top?.get("00") ? readTlv(top.get("00")!) : null;
  const transRef = inner?.get("03");
  if (!inner || !transRef || transRef.length < 6) return null;
  const bankCode = inner.get("02") ?? null;
  return { transRef, bankCode, bankName: bankCode ? (BANKS[bankCode] ?? null) : null };
}

function decode(image: Buffer, mime: string): { data: Uint8ClampedArray; width: number; height: number } | null {
  try {
    if (mime === "image/jpeg") {
      const img = jpeg.decode(image, { useTArray: true, maxMemoryUsageInMB: 256 });
      return { data: new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.length), width: img.width, height: img.height };
    }
    if (mime === "image/png") {
      const img = PNG.sync.read(image);
      return { data: new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.length), width: img.width, height: img.height };
    }
  } catch {
    /* unreadable image */
  }
  return null;
}

// ---- text ----

const THAI_DIGITS = /[๐-๙]/g;
/** Thai vowel and tone marks above / below the line: OCR often drops or swaps them. */
const MARKS = /[ัิ-ฺ็-๎]/g;
/** Letters OCR commonly confuses, folded to one form on both sides. */
const LOOKALIKE: Record<string, string> = { "ช": "ซ", "ด": "ค", "ฎ": "ฏ", "ฑ": "ท", "ผ": "พ", "ฝ": "ฟ", "บ": "ป", "ข": "ช", "ภ": "ถ", "ล": "ส" };
const TITLES = /^(นาย|นางสาว|นาง|น\.ส\.|ด\.ช\.|ด\.ญ\.|บริษัท|บจก\.?|หจก\.?|บมจ\.?|ห้างหุ้นส่วนจำกัด|mr\.?|mrs\.?|ms\.?|miss)\s*/i;
const SUFFIXES = /(จำกัด|\(มหาชน\)|มหาชน|co\.?,?\s*ltd\.?|company limited|limited)\s*$/i;

export function normalizeText(s: string): string {
  return s
    .replace(THAI_DIGITS, (d) => String(d.charCodeAt(0) - 0x0e50))
    .normalize("NFC")
    .toLowerCase()
    .replace(MARKS, "")
    .replace(/[฀-๿]/g, (c) => LOOKALIKE[c] ?? c)
    .replace(/[^0-9a-z฀-๿]/g, "");
}

/** The part of a name a slip shows: no titles or company words, first word(s) only (slips cut names short). */
export function nameKey(name: string): string {
  let n = name.trim();
  for (let i = 0; i < 3; i++) n = n.replace(TITLES, "").replace(SUFFIXES, "").trim();
  const words = n.split(/\s+/).filter(Boolean);
  // A person's first name, or the first two words of a business name.
  const key = normalizeText(words.slice(0, words[0] && normalizeText(words[0]).length >= 4 ? 1 : 2).join(""));
  return key.slice(0, 10);
}

/** Smallest edit distance between `needle` and any substring of `hay` (approximate substring match). */
export function fuzzyDistance(needle: string, hay: string): number {
  const n = needle.length;
  if (!n) return 0;
  let prev = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  let best = n;
  for (let i = 1; i <= hay.length; i++) {
    const cur = new Array<number>(n + 1);
    cur[0] = 0;
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (hay[i - 1] === needle[j - 1] ? 0 : 1));
    }
    best = Math.min(best, cur[n]!);
    prev = cur;
  }
  return best;
}

export type Found = "found" | "not_found" | "unknown";

/** Whether a name shows up in the slip text, allowing for the OCR's usual slips. */
export function findName(name: string | null, text: string): Found {
  if (!name) return "unknown";
  const key = nameKey(name);
  if (key.length < 3) return "unknown";
  const allowed = key.length >= 8 ? 2 : 1;
  return fuzzyDistance(key, normalizeText(text)) <= allowed ? "found" : "not_found";
}

/** Money amounts written on the slip (in satang), e.g. "1,500.00". */
export function amountsIn(text: string): number[] {
  const t = text.replace(THAI_DIGITS, (d) => String(d.charCodeAt(0) - 0x0e50));
  const out = new Set<number>();
  for (const m of t.matchAll(/(\d{1,3}(?:[,\s]\d{3})+|\d+)\s*[.,]\s*(\d{2})(?!\d)/g)) {
    const satang = Number(m[1]!.replace(/[,\s]/g, "")) * 100 + Number(m[2]);
    if (satang > 0) out.add(satang);
  }
  return [...out];
}

// ---- OCR worker (one, reused; jobs run one after another) ----

const LANG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "node_modules", "@tesseract.js-data", "tha", "4.0.0_best_int");
let worker: Promise<Worker> | null = null;
let jobs = 0;

async function ocr(image: Buffer, timeoutMs: number): Promise<string> {
  // Recycle the worker now and then so memory stays flat on a long-running server.
  if (worker && jobs >= 200) {
    const old = worker;
    worker = null;
    jobs = 0;
    old.then((w) => w.terminate()).catch(() => {});
  }
  worker ??= createWorker("tha", OEM.LSTM_ONLY, { langPath: LANG_DIR, cacheMethod: "none", gzip: true });
  jobs++;
  const w = await worker;
  let timer: NodeJS.Timeout | undefined;
  try {
    const res = await Promise.race([
      w.recognize(image),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("ocr timeout")), timeoutMs); }),
    ]);
    return res.data.text;
  } finally {
    clearTimeout(timer);
  }
}

/** Stops the OCR worker (tests, shutdown). */
export async function stopOcr(): Promise<void> {
  const w = worker;
  worker = null;
  jobs = 0;
  if (w) await (await w).terminate();
}

// ---- the check ----

export interface PrecheckExpectation {
  amount: number;
  /** Names the money should go to (account name, shop name). */
  receiverNames: string[];
  /** The customer's registered name, when the payment has one. */
  senderName: string | null;
}

export interface PrecheckReport {
  qr: "ok" | "missing" | "invalid" | "unsupported_image";
  trans_ref: string | null;
  sending_bank: string | null;
  ocr: "ok" | "failed" | "skipped";
  amount: Found;
  amounts_read: number[];
  receiver: Found;
  sender: Found;
  checked_at: string;
}

export async function precheckSlip(
  image: Buffer,
  mime: string,
  expect: PrecheckExpectation,
  opts: { ocr?: boolean; timeoutMs?: number } = {},
): Promise<PrecheckReport> {
  const report: PrecheckReport = {
    qr: "unsupported_image", trans_ref: null, sending_bank: null, ocr: "skipped",
    amount: "unknown", amounts_read: [], receiver: "unknown", sender: "unknown", checked_at: new Date().toISOString(),
  };
  const pixels = decode(image, mime);
  if (pixels) {
    const code = jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: "attemptBoth" });
    const qr = code ? parseSlipQr(code.data) : null;
    report.qr = qr ? "ok" : code ? "invalid" : "missing";
    if (qr) {
      report.trans_ref = qr.transRef;
      report.sending_bank = qr.bankName ?? qr.bankCode;
    }
  }
  if (opts.ocr !== false && (mime === "image/jpeg" || mime === "image/png")) {
    try {
      const text = await ocr(image, opts.timeoutMs ?? 20_000);
      report.ocr = "ok";
      report.amounts_read = amountsIn(text);
      report.amount = report.amounts_read.includes(expect.amount) ? "found" : "not_found";
      const receivers = expect.receiverNames.filter(Boolean).map((n) => findName(n, text));
      report.receiver = receivers.includes("found") ? "found" : receivers.includes("not_found") ? "not_found" : "unknown";
      report.sender = findName(expect.senderName, text);
    } catch {
      report.ocr = "failed";
    }
  }
  return report;
}

/** True when nothing in the report needs a second look (staff still approve). */
export function precheckClean(r: PrecheckReport): boolean {
  return r.qr === "ok" && r.amount === "found" && r.receiver !== "not_found" && r.sender !== "not_found";
}
