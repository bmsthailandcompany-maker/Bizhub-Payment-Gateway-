import type { FastifyInstance } from "fastify";
import { SITE_CSP, siteFooter, siteHead, siteNav, type SiteOptions } from "./site.ts";

const code = (s: string) => `<pre class="code"><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</code></pre>`;
const more = (title: string, body: string, id?: string) =>
  `<details class="more"${id ? ` id="${id}"` : ""}><summary>${title}</summary><div>${body}</div></details>`;

function docsPage(o: SiteOptions, base: string): string {
  const B = base || "https://pay.example.com";
  return `${siteHead("เอกสาร API · BIZHUB PAY", "เชื่อมต่อ BIZHUB PAY ใน 3 ขั้น: รับ key สร้างรายการชำระเงิน และรับแจ้งผลผ่าน webhook หรือใช้ปุ่มชำระเงินและปลั๊กอิน WooCommerce")}
${siteNav(o)}
<div class="docs single"><article>
<h1>เชื่อมต่อ BIZHUB PAY</h1>
<p class="lead2">เงินจากลูกค้าเข้าบัญชีร้านโดยตรง จำนวนเงินทุกช่องเป็น<b>สตางค์</b> (฿1 = 100)</p>

<div class="paths">
<a class="path" href="#nocode"><b>ไม่มีโปรแกรมเมอร์</b><span>ใช้ลิงก์ชำระเงิน ปุ่มสำเร็จรูป หรือปลั๊กอิน WooCommerce</span></a>
<a class="path" href="#quick"><b>มีระบบของตัวเอง</b><span>เชื่อม API ใน 3 ขั้น</span></a>
</div>

<h2 id="nocode">ไม่ต้องเขียนโค้ด</h2>
<ul class="plain">
<li><b>ลิงก์ชำระเงิน</b> สร้างใน Dashboard แล้วส่งทาง LINE ได้เลย</li>
<li><b>WooCommerce</b> <a href="/downloads/bizhubpay-woocommerce.zip">ดาวน์โหลดปลั๊กอิน</a> → อัปโหลดใน WordPress → ใส่ Secret key และ Webhook secret → ตั้ง Webhook URL ใน Dashboard เป็น <code>https://ร้านคุณ/?wc-api=bizhubpay</code></li>
</ul>

<h2 id="quick">เชื่อม API ใน 3 ขั้น</h2>
<ol class="steps3">
<li><h3>รับ key</h3><p>Dashboard → ตั้งค่า → API keys ใช้ <code>sk_test_…</code> ทดลองก่อน (ไม่มีเงินจริง) แล้วเปลี่ยนเป็น <code>sk_live_…</code> เมื่อพร้อม เก็บ key ไว้ฝั่งเซิร์ฟเวอร์เท่านั้น</p></li>
<li><h3>สร้างรายการ แล้วส่งลูกค้าไปจ่าย</h3>
${code(`curl ${B}/v1/payments \\
  -H "Authorization: Bearer sk_test_..." \\
  -H "Content-Type: application/json" \\
  -d '{"amount":150000,"method":"promptpay","reference":"ORDER-1001"}'`)}
<p>ได้ <code>checkout_url</code> กลับมา ส่งลูกค้าไปที่ลิงก์นั้น ลูกค้าสแกน QR หรือแนบสลิป</p></li>
<li><h3>รับแจ้งผล</h3><p>ตั้ง Webhook URL ใน Dashboard ระบบจะ POST มาเมื่อสถานะเปลี่ยน <b>ส่งสินค้าเมื่อได้ <code>payment.succeeded</code> และลายเซ็นถูกต้องเท่านั้น</b></p>
${code(`// Node.js: ตรวจลายเซ็น header Bizhub-Signature (ใช้ body ดิบ)
const p = Object.fromEntries(req.get("Bizhub-Signature").split(",").map((x) => x.split("=")));
const sig = crypto.createHmac("sha256", WEBHOOK_SECRET).update(\`\${p.t}.\${rawBody}\`).digest("hex");
const ok = p.v1?.length === sig.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(p.v1));
if (!ok || Math.abs(Date.now() / 1000 - p.t) > 300) return res.sendStatus(400);
const event = JSON.parse(rawBody);   // event.type, event.data.reference`)}</li>
</ol>
<p class="muted">ทดสอบได้ทันทีโดยไม่ต้องจ่ายจริง: <code>POST /v1/payments/:id/simulate</code> ส่ง <code>{"status":"succeeded"}</code> (เฉพาะ sk_test)</p>

<h2>รายละเอียดเพิ่มเติม</h2>
<p class="muted">กดเปิดดูเฉพาะหัวข้อที่ต้องใช้</p>

${more("ช่องข้อมูลตอนสร้างรายการ", `<table><tr><th>ช่อง</th><th>รายละเอียด</th></tr>
<tr><td><code>amount</code> *</td><td>สตางค์ 100 – 200,000,000</td></tr>
<tr><td><code>method</code> *</td><td><code>promptpay</code> · <code>card</code> · <code>bank_transfer</code></td></tr>
<tr><td><code>reference</code></td><td>เลขออเดอร์ของคุณ</td></tr>
<tr><td><code>description</code></td><td>ข้อความที่ลูกค้าเห็น</td></tr>
<tr><td><code>customer_name</code></td><td>ชื่อลูกค้า ใช้เทียบกับชื่อผู้โอนในสลิป</td></tr>
<tr><td><code>metadata</code></td><td>ข้อมูลของคุณ key/value ไม่เกิน 20 คู่</td></tr>
<tr><td><code>return_url</code></td><td>หน้าที่พาลูกค้ากลับเมื่อจ่ายเสร็จ</td></tr>
<tr><td><code>expires_in</code></td><td>วินาทีก่อนหมดอายุ (60 – 604800)</td></tr></table>
<p>ใส่ header <code>Idempotency-Key</code> (เช่นเลขออเดอร์) ถ้าส่งซ้ำด้วย key เดิมจะได้รายการเดิม ไม่สร้างซ้ำ</p>
<p>สถานะ: <code>pending</code> → <code>awaiting_review</code> (มีสลิปรอตรวจ) → <code>succeeded</code> / <code>failed</code> / <code>expired</code> / <code>cancelled</code></p>`, "create")}

${more("Endpoint ทั้งหมด", `<table>
<tr><td><code>POST /v1/payments</code></td><td>สร้างรายการ</td></tr>
<tr><td><code>GET /v1/payments/:id</code></td><td>ดูรายการ</td></tr>
<tr><td><code>GET /v1/payments</code></td><td>ค้นหา: <code>status</code>, <code>reference</code>, <code>limit</code> (≤100), หน้าถัดไปด้วย <code>starting_after</code> เมื่อ <code>has_more</code></td></tr>
<tr><td><code>POST /v1/payments/:id/cancel</code></td><td>ยกเลิกรายการที่ยังไม่จ่าย</td></tr>
<tr><td><code>POST /v1/payments/:id/approve</code></td><td>ยืนยันว่าเงินเข้าแล้ว</td></tr>
<tr><td><code>POST /v1/payments/:id/reject</code></td><td>ปฏิเสธสลิป</td></tr>
<tr><td><code>POST /v1/payments/:id/refunds</code></td><td>คืนเงิน <code>{"amount","reason"}</code> ไม่ใส่ amount = คืนที่เหลือทั้งหมด</td></tr>
<tr><td><code>GET /v1/payments/:id/refunds</code></td><td>ประวัติคืนเงิน</td></tr>
<tr><td><code>GET /v1/payments/:id/slip</code></td><td>รูปสลิป</td></tr>
<tr><td><code>GET /v1/merchant</code></td><td>ข้อมูลร้าน และ webhook secret</td></tr>
<tr><td><code>/v1/pos/…</code></td><td>products, orders, orders/:id/confirm-cash, expenses, summary</td></tr></table>
<p>คืนเงินรายการบัตร: คืนเข้าบัตรอัตโนมัติ · PromptPay / โอนเงิน: ระบบบันทึกการคืน ร้านโอนคืนลูกค้าเอง</p>`, "endpoints")}

${more("Webhook events", `<table>
<tr><td><code>payment.succeeded</code></td><td>ได้รับเงินแล้ว ส่งสินค้าได้</td></tr>
<tr><td><code>payment.awaiting_review</code></td><td>ลูกค้าแนบสลิป รอร้านตรวจ</td></tr>
<tr><td><code>payment.failed</code> · <code>expired</code> · <code>cancelled</code></td><td>จบโดยไม่ได้เงิน</td></tr>
<tr><td><code>payment.slip_rejected</code></td><td>สลิปไม่ผ่าน</td></tr>
<tr><td><code>payment.refunded</code></td><td>คืนเงิน</td></tr>
<tr><td><code>payment.created</code> · <code>payment.bank_confirmed</code></td><td>สร้างรายการ · ธนาคารยืนยันยอด</td></tr></table>
<p>ตอบ 2xx ภายใน 10 วินาที ถ้าไม่สำเร็จระบบส่งซ้ำได้นานถึง 1 วัน อาจได้ event ซ้ำ ใช้ <code>id</code> กันทำซ้ำ</p>`, "events")}

${more("ตรวจลายเซ็นด้วย PHP / Python", `<h3>PHP</h3>${code(`$body = file_get_contents("php://input");
parse_str(str_replace(",", "&", $_SERVER["HTTP_BIZHUB_SIGNATURE"] ?? ""), $s);
$ok = hash_equals(hash_hmac("sha256", "{$s['t']}.$body", $secret), $s["v1"] ?? "")
   && abs(time() - (int)$s["t"]) < 300;`)}
<h3>Python</h3>${code(`p = dict(x.split("=", 1) for x in header.split(","))
sig = hmac.new(secret.encode(), f"{p['t']}.".encode() + body, hashlib.sha256).hexdigest()
ok = hmac.compare_digest(sig, p["v1"]) and abs(time.time() - int(p["t"])) < 300`)}`, "verify")}

${more("ปุ่มชำระเงินบนเว็บ (JavaScript)", `<p>สร้างรายการที่เซิร์ฟเวอร์ แล้ววาง <code>checkout_url</code> ในหน้าเว็บ:</p>
${code(`<div data-bizhubpay-checkout="CHECKOUT_URL"></div>
<script src="${B}/js/bizhubpay.js" async></script>`)}
<p>ได้ event <code>bizhubpay:succeeded</code> / <code>bizhubpay:closed</code> บนหน้าเว็บ (ยืนยันด้วย webhook ก่อนส่งสินค้าเสมอ)</p>`, "button")}

${more("Error", `${code(`{ "error": { "code": "validation_error", "message": "Invalid request", "details": [ … ] } }`)}
<p>400 ข้อมูลผิด · 401 key ผิด · 404 ไม่พบ · 409 สถานะไม่อนุญาต · 5xx ลองใหม่ด้วย Idempotency-Key เดิม และดู <a href="/status">สถานะระบบ</a></p>`, "errors")}
</article></div>
${siteFooter(o)}`;
}

export async function docsRoutes(app: FastifyInstance, o: SiteOptions & { publicBaseUrl: string }) {
  app.get("/docs", async (_req, reply) =>
    reply.type("text/html; charset=utf-8").header("Content-Security-Policy", SITE_CSP).header("Cache-Control", "no-cache").send(docsPage(o, o.publicBaseUrl)));
}
