import type { FastifyInstance } from "fastify";
import type { BillingService } from "../services/billing.ts";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const baht = (satang: number) => "฿" + (satang / 100).toLocaleString("th-TH", { maximumFractionDigits: 2 });

export interface SiteOptions {
  billing: BillingService;
  signupEnabled: boolean;
  contact: string | null;
  operatorName: string;
  publicBaseUrl?: string;
}

export const SITE_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export function siteHead(title: string, description: string): string {
  return `<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(description)}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}"><meta property="og:image" content="/assets/icon-512.png">
<link rel="icon" href="/assets/icon-192.png" type="image/png"><link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="#061e50">
<link rel="stylesheet" href="/assets/site.css"></head><body>`;
}

export function siteNav(o: SiteOptions): string {
  const join = o.signupEnabled ? `<a class="btn primary" href="/signup">เริ่มใช้ฟรี</a>` : `<a class="btn primary" href="/#contact">ติดต่อเรา</a>`;
  return `<header class="nav"><div class="wrap"><a class="logo" href="/"><img src="/assets/icon-192.png" alt="">BIZHUB<span>PAY</span></a>
<div class="links"><a href="/#features">ฟีเจอร์</a><a href="/#pricing">ราคา</a><a href="/docs">นักพัฒนา</a><a href="/dashboard">เข้าสู่ระบบ</a>${join}</div></div></header>`;
}

export function siteFooter(o: SiteOptions): string {
  return `<footer><div class="wrap"><span>© ${new Date().getFullYear()} ${esc(o.operatorName)}</span>
<div class="links"><a href="/docs">เอกสาร API</a><a href="/install">ติดตั้งแอป</a><a href="/status">สถานะระบบ</a><a href="/terms">เงื่อนไขการใช้บริการ</a><a href="/privacy">ความเป็นส่วนตัว</a></div></div></footer></body></html>`;
}

function pricing(o: SiteOptions): string {
  const plans = o.billing.plans().filter((p) => p.active === 1);
  if (!plans.length) {
    return `<div class="card price solo"><h3>ราคาตามขนาดธุรกิจ</h3>
<p>เริ่มทดลองในโหมดทดสอบได้ฟรี ไม่มีค่าธรรมเนียมแอบแฝง และเงินเข้าบัญชีคุณเต็มจำนวน</p><p class="mt"><a class="btn primary" href="#contact">สอบถามราคา</a></p></div>`;
  }
  return `<div class="grid3">${plans
    .map((p) => {
      const lines = [
        p.included_transactions ? `รวม ${p.included_transactions.toLocaleString("th-TH")} รายการต่อเดือน` : null,
        p.per_transaction_fee ? `${p.included_transactions ? "รายการที่เกิน " : ""}${baht(p.per_transaction_fee)} ต่อรายการ` : null,
        p.percent_fee_bps ? `${(p.percent_fee_bps / 100).toLocaleString("th-TH")}% ของยอดรับชำระ` : "ไม่หักเปอร์เซ็นต์จากยอดขาย",
        "เงินเข้าบัญชีร้านทันที",
        "พนักงานไม่จำกัด · แจ้งเตือนมือถือ",
      ].filter(Boolean);
      return `<div class="card price"><h3>${esc(p.name)}</h3><div class="amount">${baht(p.monthly_fee)}<small class="per">/เดือน</small></div>
<ul>${lines.map((l) => `<li>${esc(l!)}</li>`).join("")}</ul><p class="muted">ราคายังไม่รวม VAT 7%</p></div>`;
    })
    .join("")}</div>`;
}

function landing(o: SiteOptions): string {
  const contact = o.contact ? esc(o.contact) : "";
  const cta = o.signupEnabled ? `<a class="btn orange" href="/signup">เริ่มใช้ฟรี</a>` : `<a class="btn orange" href="#contact">ติดต่อทีมงาน</a>`;
  return `${siteHead("BIZHUB PAY · รับเงิน PromptPay เข้าบัญชีร้านทันที พร้อมตรวจสลิป", "ระบบรับชำระเงินสำหรับธุรกิจไทย QR พร้อมเพย์ ลิงก์ชำระเงิน ตรวจสลิปอัตโนมัติ POS หน้าร้าน เงินเข้าบัญชีร้านโดยตรง ไม่หักเปอร์เซ็นต์")}
${siteNav(o)}
<main>
<section class="hero"><div class="wrap"><div>
<h1>รับเงินเข้าบัญชีร้าน<em>ทันที</em><br>ไม่ต้องรอเคลียร์ริ่ง ไม่หักเปอร์เซ็นต์</h1>
<p class="lead">สร้าง QR พร้อมเพย์และลิงก์ชำระเงินในไม่กี่วินาที ลูกค้าโอนแล้วระบบตรวจสลิปให้ แจ้งเตือนพนักงานบนมือถือ ใช้ได้ทั้งหน้าร้านและออนไลน์</p>
<div class="cta">${cta}<a class="btn ghost" href="/docs">ดูเอกสาร API</a></div>
<div class="points"><span>✓ เงินเข้าบัญชีคุณโดยตรง</span><span>✓ ตรวจ QR สลิป + กันสลิปซ้ำ</span><span>✓ ใช้ได้ทุกธนาคาร</span></div>
</div>
<div class="phone"><div class="muted small">ร้านกาแฟของคุณ</div><div class="amt">฿1,500.00</div><div class="qr" role="img" aria-label="QR พร้อมเพย์"></div>
<div class="ok">✓ ตรวจสลิปผ่าน · เงินเข้าแล้ว</div></div></div></section>

<section id="features"><div class="wrap"><h2>ทุกอย่างที่ร้านต้องใช้รับเงิน</h2><p class="sub">ตั้งแต่สร้างลิงก์ชำระเงินจนถึงปิดยอดสิ้นวัน อยู่ในที่เดียว</p>
<div class="grid3">
<div class="card"><div class="ico">⚡</div><h3>QR พร้อมเพย์ + ลิงก์ชำระเงิน</h3><p>สร้างลิงก์ส่งทาง LINE ได้ทันที QR ใส่ยอดให้ลูกค้าอัตโนมัติ สแกนได้ทุกธนาคาร</p></div>
<div class="card"><div class="ico">🔎</div><h3>ตรวจสลิปก่อนถึงพนักงาน</h3><p>อ่าน QR ในสลิป เช็กยอด ชื่อผู้รับ ชื่อผู้โอน และปฏิเสธสลิปที่เคยใช้แล้วอัตโนมัติ</p></div>
<div class="card"><div class="ico">🔔</div><h3>แจ้งเตือนบนมือถือ</h3><p>เงินเข้าหรือมีสลิปรอตรวจ พนักงานรู้ทันทีแม้ไม่ได้เปิดแอป ติดตั้งเป็นแอปได้โดยไม่ต้องโหลดจาก Store</p></div>
<div class="card"><div class="ico">🧾</div><h3>POS หน้าร้าน</h3><p>สินค้า ออเดอร์ รับเงินสด รายจ่าย และสรุปกำไรรายวัน แยกข้อมูลทดสอบกับของจริง</p></div>
<div class="card"><div class="ico">👥</div><h3>ทีมงานหลายระดับ</h3><p>เจ้าของร้าน ผู้จัดการ แคชเชียร์ ฝ่ายบัญชี แต่ละคนเห็นเฉพาะสิ่งที่ต้องใช้ พร้อมประวัติการใช้งาน</p></div>
<div class="card"><div class="ico">🔐</div><h3>ปลอดภัยแบบระบบการเงิน</h3><p>ยืนยันตัวตน 2 ชั้น webhook ลงลายเซ็น สำรองข้อมูลอัตโนมัติ และไม่เก็บเลขบัตรของลูกค้า</p></div>
</div></div></section>

<section class="white"><div class="wrap"><h2>ต่างจากเกตเวย์ทั่วไปอย่างไร</h2><p class="sub">เราไม่ถือเงินของคุณ จึงไม่ต้องรอเงินเข้าหลายวัน และไม่ต้องจ่ายเปอร์เซ็นต์ทุกรายการ</p>
<table class="compare"><thead><tr><th></th><th>เกตเวย์ทั่วไป</th><th>BIZHUB PAY</th></tr></thead><tbody>
<tr><td>เงินเข้าบัญชีร้าน</td><td>รอรอบโอน 1–7 วัน</td><td class="y">ทันทีที่ลูกค้าโอน</td></tr>
<tr><td>ค่าธรรมเนียม PromptPay</td><td>ประมาณ 1.5–3.65% ต่อรายการ</td><td class="y">รายเดือนคงที่</td></tr>
<tr><td>ตรวจสลิป + กันสลิปซ้ำ</td><td>ไม่มี</td><td class="y">มี</td></tr>
<tr><td>POS + ทีมงาน + แจ้งเตือนมือถือ</td><td>แยกระบบ</td><td class="y">รวมในที่เดียว</td></tr>
</tbody></table></div></section>

<section><div class="wrap"><h2>เริ่มรับเงินใน 4 ขั้นตอน</h2><p class="sub">ไม่ต้องมีทีมโปรแกรมเมอร์</p>
<div class="steps">
<div class="card"><h3>สมัคร</h3><p>กรอกข้อมูลร้าน ลองโหมดทดสอบได้ทันที</p></div>
<div class="card"><h3>ยืนยันตัวตน</h3><p>แนบเอกสารร้านและบัญชีรับเงินของคุณ</p></div>
<div class="card"><h3>สร้างลิงก์</h3><p>ใส่ยอด ส่งลิงก์หรือ QR ให้ลูกค้า</p></div>
<div class="card"><h3>รับเงิน</h3><p>เงินเข้าบัญชีคุณ ระบบตรวจและแจ้งเตือนให้</p></div>
</div></div></section>

<section id="pricing" class="white"><div class="wrap"><h2>ราคา</h2><p class="sub">จ่ายรายเดือนตามขนาดธุรกิจ ไม่มีค่าติดตั้ง ยกเลิกได้ทุกเมื่อ</p>${pricing(o)}</div></section>

<section class="dev"><div class="wrap"><div><h2>สำหรับนักพัฒนา</h2>
<p>REST API ภาษาไทย มีโหมดทดสอบแยก webhook ลงลายเซ็น idempotency key ปุ่มชำระเงินฝังเว็บ 1 บรรทัด และปลั๊กอิน WooCommerce</p>
<p class="mt"><a class="btn orange" href="/docs">อ่านเอกสาร API</a></p></div>
<pre class="code">curl ${esc(o.publicBaseUrl || "https://pay.example.com")}/v1/payments \\
  -H "Authorization: Bearer sk_test_..." \\
  -H "Content-Type: application/json" \\
  -d '{"amount": 150000, "method": "promptpay",
       "reference": "ORDER-1001"}'</pre></div></section>

<section class="faq"><div class="wrap narrow"><h2>คำถามที่พบบ่อย</h2><p class="sub"></p>
<details><summary>เงินเข้าบัญชีใคร?</summary><p>เข้าบัญชีธนาคารหรือพร้อมเพย์ของร้านคุณโดยตรง BIZHUB PAY ไม่ได้ถือเงินแทน จึงไม่มีรอบโอนและไม่หักเปอร์เซ็นต์</p></details>
<details><summary>ตรวจสลิปปลอมได้ไหม?</summary><p>ระบบอ่าน QR ในสลิปที่ธนาคารใส่ไว้ ตรวจยอด ชื่อผู้รับ ชื่อผู้โอน และปฏิเสธสลิปที่เคยใช้แล้ว ถ้าเชื่อมบริการตรวจสลิปกับธนาคาร ระบบจะยืนยันรายการให้อัตโนมัติ</p></details>
<details><summary>ต้องใช้โปรแกรมเมอร์ไหม?</summary><p>ไม่ต้อง สร้างลิงก์ชำระเงินจาก Dashboard แล้วส่งทาง LINE ได้เลย ถ้ามีเว็บไซต์ ใช้ปุ่มชำระเงินหรือปลั๊กอิน WooCommerce ได้</p></details>
<details><summary>รับบัตรเครดิตได้ไหม?</summary><p>ได้ ผ่านผู้ให้บริการรับชำระบัตรที่ได้รับอนุญาต ระบบไม่เห็นและไม่เก็บเลขบัตร</p></details>
<details><summary>ข้อมูลปลอดภัยแค่ไหน?</summary><p>เข้ารหัสทุกการเชื่อมต่อ ยืนยันตัวตน 2 ชั้น สำรองข้อมูลอัตโนมัติไปเก็บนอกเครื่อง และปฏิบัติตาม PDPA</p></details>
</div></section>

<section class="final" id="contact"><div class="wrap"><h2>พร้อมรับเงินแบบไม่ต้องรอแล้วหรือยัง?</h2>
<p>${contact ? `ติดต่อทีมงาน: ${contact}` : "ทีมงานพร้อมช่วยตั้งค่าให้ร้านคุณ"}</p>
<div class="cta center mt">${cta}<a class="btn ghost" href="/dashboard">เข้าสู่ระบบ</a></div></div></section>
</main>
${siteFooter(o)}`;
}

export async function siteRoutes(app: FastifyInstance, o: SiteOptions) {
  app.get("/", async (_req, reply) =>
    reply.type("text/html; charset=utf-8").header("Content-Security-Policy", SITE_CSP).header("Cache-Control", "no-cache").send(landing(o)));
}
