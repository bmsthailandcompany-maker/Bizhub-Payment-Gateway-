import type { FastifyInstance } from "fastify";
import { SITE_CSP, siteFooter, siteHead, siteNav, type SiteOptions } from "./site.ts";

const code = (s: string) => `<pre class="code"><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</code></pre>`;

function docsPage(o: SiteOptions, base: string): string {
  const B = base || "https://pay.example.com";
  return `${siteHead("เอกสาร API · BIZHUB PAY", "คู่มือเชื่อมต่อ BIZHUB PAY: สร้างรายการชำระเงิน PromptPay บัตร โอนเงิน webhook คืนเงิน ปุ่มชำระเงิน และปลั๊กอิน WooCommerce")}
${siteNav(o)}
<div class="docs">
<nav aria-label="สารบัญ">
<b>เริ่มต้น</b><a href="#start">ภาพรวม</a><a href="#auth">API key และโหมดทดสอบ</a><a href="#flow">ขั้นตอนการชำระเงิน</a>
<b>Payments</b><a href="#create">สร้างรายการ</a><a href="#object">ข้อมูล payment</a><a href="#retrieve">ดู / ค้นหารายการ</a><a href="#actions">ยกเลิก อนุมัติ ปฏิเสธ</a><a href="#refunds">คืนเงิน</a><a href="#simulate">จำลองผล (ทดสอบ)</a>
<b>Webhooks</b><a href="#webhooks">รับแจ้งผล</a><a href="#verify">ตรวจลายเซ็น</a>
<b>อื่น ๆ</b><a href="#idempotency">Idempotency</a><a href="#errors">Error</a><a href="#button">ปุ่มชำระเงิน (JS)</a><a href="#woocommerce">WooCommerce</a><a href="#pos">POS API</a>
</nav>
<article>
<h1 id="start">เอกสาร API</h1>
<p>BIZHUB PAY เป็น REST API รับและส่ง JSON ทุกคำขอใช้ HTTPS ไปที่ <code>${B}</code> จำนวนเงินทุกช่องเป็น<b>สตางค์</b> (฿1 = 100) สกุลเงิน THB เท่านั้น เวลาเป็น ISO 8601 (UTC)</p>
<div class="callout">เงินจากลูกค้าเข้าบัญชีร้านของคุณโดยตรง BIZHUB PAY ไม่ได้ถือเงิน จึงไม่มีรอบโอนเงิน (payout)</div>

<h2 id="auth">API key และโหมดทดสอบ</h2>
<p>สร้าง key ได้ที่ Dashboard → ตั้งค่า → API keys ส่งใน header <code>Authorization: Bearer &lt;key&gt;</code></p>
<table><tr><th>Key</th><th>ใช้ทำอะไร</th></tr>
<tr><td><code>sk_test_…</code></td><td>โหมดทดสอบ ไม่มีเงินจริง ข้อมูลแยกจากของจริง ใช้ <a href="#simulate">simulate</a> ได้</td></tr>
<tr><td><code>sk_live_…</code></td><td>รับเงินจริง ใช้ได้หลังยืนยันตัวตนร้านแล้ว</td></tr></table>
<p>เก็บ key ไว้ฝั่งเซิร์ฟเวอร์เท่านั้น ห้ามใส่ในหน้าเว็บหรือแอปมือถือ</p>
${code(`curl ${B}/v1/merchant -H "Authorization: Bearer sk_test_..."`)}

<h2 id="flow">ขั้นตอนการชำระเงิน</h2>
<ol><li>เซิร์ฟเวอร์ของคุณสร้าง payment ด้วย <code>POST /v1/payments</code></li>
<li>ส่งลูกค้าไปที่ <code>checkout_url</code> (หรือใช้ <a href="#button">ปุ่มชำระเงิน</a>) ลูกค้าสแกน QR / จ่ายบัตร / แนบสลิป</li>
<li>เมื่อสถานะเปลี่ยน ระบบส่ง <a href="#webhooks">webhook</a> มาที่เซิร์ฟเวอร์คุณ และพาลูกค้ากลับไปที่ <code>return_url</code></li>
<li>ส่งสินค้าเมื่อได้ <code>payment.succeeded</code> เท่านั้น อย่าเชื่อแค่การที่ลูกค้ากลับมาที่ <code>return_url</code></li></ol>
<p>สถานะ: <code>pending</code> → <code>awaiting_review</code> (มีสลิปรอร้านตรวจ) → <code>succeeded</code> หรือ <code>failed</code> / <code>expired</code> / <code>cancelled</code></p>

<h2 id="create"><span class="ep post">POST</span>/v1/payments</h2>
<table><tr><th>ช่อง</th><th>รายละเอียด</th></tr>
<tr><td><code>amount</code> *</td><td>จำนวนเงินเป็นสตางค์ 100 – 200,000,000 (฿1 – ฿2,000,000)</td></tr>
<tr><td><code>method</code> *</td><td><code>promptpay</code> · <code>card</code> · <code>bank_transfer</code></td></tr>
<tr><td><code>reference</code></td><td>เลขออเดอร์ของคุณ (≤100 ตัว) ใช้ค้นหาได้</td></tr>
<tr><td><code>description</code></td><td>ข้อความที่ลูกค้าเห็น (≤255 ตัว)</td></tr>
<tr><td><code>customer_name</code></td><td>ชื่อลูกค้าที่ลงทะเบียน ระบบเทียบกับชื่อผู้โอนในสลิป</td></tr>
<tr><td><code>metadata</code></td><td>ข้อมูลของคุณเอง key/value ไม่เกิน 20 คู่</td></tr>
<tr><td><code>return_url</code></td><td>หน้าที่พาลูกค้ากลับเมื่อจ่ายเสร็จ (http/https)</td></tr>
<tr><td><code>expires_in</code></td><td>วินาทีก่อนหมดอายุ 60 – 604800</td></tr></table>
${code(`curl ${B}/v1/payments \\
  -H "Authorization: Bearer sk_test_..." \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: order-1001" \\
  -d '{"amount":150000,"method":"promptpay","reference":"ORDER-1001",
       "customer_name":"สมชาย ใจดี","return_url":"https://shop.example.com/thanks"}'`)}
<h3>Node.js</h3>
${code(`const res = await fetch("${B}/v1/payments", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.BIZHUB_SECRET_KEY}\`,
    "Content-Type": "application/json",
    "Idempotency-Key": order.id,
  },
  body: JSON.stringify({ amount: order.totalSatang, method: "promptpay", reference: order.id }),
});
const payment = await res.json();
// redirect ลูกค้าไปที่ payment.checkout_url`)}
<h3>PHP</h3>
${code(`$ch = curl_init("${B}/v1/payments");
curl_setopt_array($ch, [
  CURLOPT_POST => true,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => [
    "Authorization: Bearer " . getenv("BIZHUB_SECRET_KEY"),
    "Content-Type: application/json",
    "Idempotency-Key: " . $orderId,
  ],
  CURLOPT_POSTFIELDS => json_encode(["amount" => 150000, "method" => "promptpay", "reference" => $orderId]),
]);
$payment = json_decode(curl_exec($ch), true);
header("Location: " . $payment["checkout_url"]);`)}

<h2 id="object">ข้อมูล payment</h2>
${code(`{
  "id": "pay_…",
  "object": "payment",
  "livemode": false,
  "amount": 150000,
  "currency": "THB",
  "method": "promptpay",
  "status": "pending",
  "reference": "ORDER-1001",
  "description": null,
  "metadata": {},
  "checkout_url": "${B}/checkout/pay_…",
  "return_url": "https://shop.example.com/thanks",
  "promptpay": { "payload": "000201…", "qr_image_url": "${B}/checkout/pay_…/qr.png" },
  "payment_code": "AB12CD",
  "customer_name": "สมชาย ใจดี",
  "refunded_amount": 0,
  "refund_status": "none",
  "confirmed_by": null,
  "has_slip": false,
  "slip_verification": null,
  "failure_reason": null,
  "expires_at": "…", "paid_at": null, "created_at": "…", "updated_at": "…"
}`)}
<p><code>confirmed_by</code> บอกว่าใครยืนยันเงินเข้า: <code>card</code>, <code>slip</code>, <code>bank</code> หรือ <code>manual</code> (พนักงานกดอนุมัติ)</p>

<h2 id="retrieve"><span class="ep">GET</span>/v1/payments/:id · <span class="ep">GET</span>/v1/payments</h2>
<p>รายการเรียงจากใหม่ไปเก่า กรองด้วย <code>status</code>, <code>reference</code> กำหนด <code>limit</code> (1–100 ค่าเริ่มต้น 20) และหน้าถัดไปด้วย <code>starting_after=&lt;id สุดท้ายของหน้าก่อน&gt;</code> เมื่อ <code>has_more</code> เป็น <code>true</code></p>
${code(`curl "${B}/v1/payments?status=succeeded&limit=50" -H "Authorization: Bearer sk_test_..."
# { "object": "list", "data": [ … ], "has_more": true }`)}

<h2 id="actions">ยกเลิก อนุมัติ ปฏิเสธ</h2>
<table><tr><th>Endpoint</th><th>ใช้เมื่อ</th></tr>
<tr><td><span class="ep post">POST</span><code>/v1/payments/:id/cancel</code></td><td>ยกเลิกรายการที่ยังไม่จ่าย</td></tr>
<tr><td><span class="ep post">POST</span><code>/v1/payments/:id/approve</code></td><td>ยืนยันว่าเงินโอนเข้าแล้ว (PromptPay / โอนเงิน)</td></tr>
<tr><td><span class="ep post">POST</span><code>/v1/payments/:id/reject</code></td><td>ปฏิเสธสลิป ส่ง <code>{"reason":"…"}</code> ได้</td></tr>
<tr><td><span class="ep">GET</span><code>/v1/payments/:id/slip</code></td><td>ดาวน์โหลดรูปสลิป</td></tr>
<tr><td><span class="ep">GET</span><code>/v1/payments/:id/slip-checks</code></td><td>ประวัติการตรวจสลิป</td></tr></table>

<h2 id="refunds"><span class="ep post">POST</span>/v1/payments/:id/refunds</h2>
<p>คืนเงินเต็มจำนวนหรือบางส่วน (ไม่ใส่ <code>amount</code> = คืนส่วนที่เหลือทั้งหมด) คืนได้หลายครั้งจนครบยอด รายการบัตรคืนผ่านผู้ให้บริการบัตรอัตโนมัติ รายการ PromptPay / โอนเงิน ระบบ<b>บันทึก</b>การคืน ร้านต้องโอนคืนลูกค้าเอง (เพราะเงินอยู่ในบัญชีร้าน)</p>
${code(`curl ${B}/v1/payments/pay_…/refunds \\
  -H "Authorization: Bearer sk_test_..." -H "Content-Type: application/json" \\
  -d '{"amount":50000,"reason":"สินค้าหมด"}'
# 201 { "id": "rf_…", "object": "refund", "amount": 50000, "kind": "card" | "manual", "status": "succeeded", … }`)}
<p>ดูประวัติด้วย <span class="ep">GET</span><code>/v1/payments/:id/refunds</code> ข้อมูล payment จะมี <code>refunded_amount</code> และ <code>refund_status</code> (<code>none</code> / <code>partial</code> / <code>full</code>)</p>

<h2 id="simulate"><span class="ep post">POST</span>/v1/payments/:id/simulate</h2>
<p>ใช้กับ <code>sk_test_</code> เท่านั้น ส่ง <code>{"status":"succeeded"}</code> หรือ <code>{"status":"failed"}</code> เพื่อทดสอบ webhook และหน้าร้านของคุณ</p>

<h2 id="webhooks">Webhooks</h2>
<p>ตั้ง URL ที่ Dashboard → ตั้งค่า ระบบ POST JSON มาทุกครั้งที่สถานะเปลี่ยน ตอบ <code>2xx</code> ภายใน 10 วินาที ถ้าไม่สำเร็จจะส่งซ้ำหลัง 1 นาที 5 นาที 30 นาที 2, 6, 12 และ 24 ชั่วโมง อาจได้ event เดิมซ้ำ ให้ใช้ <code>id</code> กันประมวลผลซ้ำ</p>
<table><tr><th>Event</th><th>เกิดเมื่อ</th></tr>
<tr><td><code>payment.created</code></td><td>สร้างรายการ</td></tr>
<tr><td><code>payment.awaiting_review</code></td><td>ลูกค้าแนบสลิป รอร้านตรวจ</td></tr>
<tr><td><code>payment.succeeded</code></td><td>ได้รับเงินแล้ว ส่งสินค้าได้</td></tr>
<tr><td><code>payment.failed</code> · <code>payment.expired</code> · <code>payment.cancelled</code></td><td>รายการจบโดยไม่ได้เงิน</td></tr>
<tr><td><code>payment.slip_rejected</code></td><td>สลิปไม่ผ่าน (ลูกค้าแนบใหม่ได้)</td></tr>
<tr><td><code>payment.bank_confirmed</code></td><td>ธนาคารยืนยันยอดเข้าบัญชี</td></tr>
<tr><td><code>payment.refunded</code></td><td>คืนเงิน (มีช่อง <code>refund</code> เพิ่ม)</td></tr></table>
${code(`POST /your/webhook
Bizhub-Signature: t=1767225600,v1=5f2b…
Content-Type: application/json

{ "id": "evt_…", "object": "event", "type": "payment.succeeded",
  "created_at": "…", "data": { "id": "pay_…", "object": "payment", "status": "succeeded", … } }`)}

<h2 id="verify">ตรวจลายเซ็น webhook</h2>
<p>คำนวณ HMAC-SHA256 ของ <code>"&lt;t&gt;.&lt;raw body&gt;"</code> ด้วย webhook secret (ดูได้ใน Dashboard หรือ <code>GET /v1/merchant</code>) เทียบกับ <code>v1</code> และปฏิเสธถ้า <code>t</code> เก่ากว่า 5 นาที ต้องใช้ body ดิบก่อน parse JSON</p>
<h3>Node.js (Express)</h3>
${code(`import crypto from "node:crypto";
app.post("/webhooks/bizhub", express.raw({ type: "application/json" }), (req, res) => {
  const header = req.get("Bizhub-Signature") || "";
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  const expected = crypto.createHmac("sha256", process.env.BIZHUB_WEBHOOK_SECRET)
    .update(\`\${parts.t}.\${req.body}\`).digest("hex");
  const fresh = Math.abs(Date.now() / 1000 - Number(parts.t)) < 300;
  const ok = parts.v1 && parts.v1.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(parts.v1), Buffer.from(expected));
  if (!ok || !fresh) return res.sendStatus(400);
  const event = JSON.parse(req.body);
  if (event.type === "payment.succeeded") markOrderPaid(event.data.reference);
  res.sendStatus(200);
});`)}
<h3>PHP</h3>
${code(`$body = file_get_contents("php://input");
parse_str(str_replace(",", "&", $_SERVER["HTTP_BIZHUB_SIGNATURE"] ?? ""), $sig);
$expected = hash_hmac("sha256", ($sig["t"] ?? "") . "." . $body, getenv("BIZHUB_WEBHOOK_SECRET"));
if (!hash_equals($expected, $sig["v1"] ?? "") || abs(time() - (int)($sig["t"] ?? 0)) > 300) {
  http_response_code(400); exit;
}
$event = json_decode($body, true);`)}
<h3>Python</h3>
${code(`import hmac, hashlib, time
def verify(body: bytes, header: str, secret: str) -> bool:
    parts = dict(p.split("=", 1) for p in header.split(","))
    expected = hmac.new(secret.encode(), f"{parts['t']}.".encode() + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts.get("v1", "")) and abs(time.time() - int(parts["t"])) < 300`)}

<h2 id="idempotency">Idempotency</h2>
<p>ใส่ header <code>Idempotency-Key</code> (≤255 ตัว เช่นเลขออเดอร์) ใน <code>POST /v1/payments</code> ถ้าเน็ตหลุดแล้วส่งซ้ำด้วย key เดิม จะได้ payment เดิมกลับมา ไม่สร้างรายการซ้ำ</p>

<h2 id="errors">Error</h2>
${code(`HTTP 400
{ "error": { "code": "validation_error", "message": "Invalid request",
             "details": [ { "path": "amount", "message": "Too small: expected number to be >=100" } ] } }`)}
<table><tr><th>HTTP</th><th>ความหมาย</th></tr>
<tr><td>400</td><td>ข้อมูลไม่ถูกต้อง (<code>validation_error</code>, <code>invalid_amount</code> ฯลฯ)</td></tr>
<tr><td>401</td><td>API key ผิดหรือไม่ได้ส่ง</td></tr>
<tr><td>404</td><td>ไม่พบรายการ (หรือเป็นของโหมด/ร้านอื่น)</td></tr>
<tr><td>409</td><td>สถานะไม่อนุญาต เช่น ยกเลิกรายการที่จ่ายแล้ว (<code>invalid_state</code>)</td></tr>
<tr><td>5xx</td><td>ฝั่งเรามีปัญหา ลองใหม่ด้วย Idempotency-Key เดิม ดู <a href="/status">สถานะระบบ</a></td></tr></table>

<h2 id="button">ปุ่มชำระเงิน (JavaScript)</h2>
<p>สร้าง payment ฝั่งเซิร์ฟเวอร์ แล้ววาง <code>checkout_url</code> ลงในหน้าเว็บ สคริปต์จะสร้างปุ่ม เปิดหน้าชำระเงินในหน้าต่างใหม่ และแจ้งผลกลับมาที่หน้าเว็บของคุณ</p>
${code(`<div data-bizhubpay-checkout="${B}/checkout/pay_…" data-label="ชำระเงิน ฿1,500"></div>
<script src="${B}/js/bizhubpay.js" async></script>
<script>
  document.addEventListener("bizhubpay:succeeded", (e) => {
    // e.detail = { id, status } — ยืนยันกับเซิร์ฟเวอร์ (webhook) ก่อนส่งสินค้าเสมอ
    location.href = "/orders/thanks";
  });
</script>`)}
<p>Event ที่ได้: <code>bizhubpay:succeeded</code>, <code>bizhubpay:awaiting_review</code>, <code>bizhubpay:failed</code>, <code>bizhubpay:expired</code>, <code>bizhubpay:cancelled</code>, <code>bizhubpay:closed</code> (ลูกค้าปิดหน้าต่าง) ถ้าเบราว์เซอร์บล็อกป๊อปอัป ปุ่มจะพาไปหน้าชำระเงินในแท็บเดิมแทน เรียกเองได้ด้วย <code>BizhubPay.open(checkoutUrl)</code></p>

<h2 id="woocommerce">ปลั๊กอิน WooCommerce</h2>
<ol><li>ดาวน์โหลด <a href="/downloads/bizhubpay-woocommerce.zip">bizhubpay-woocommerce.zip</a></li>
<li>WordPress → ปลั๊กอิน → เพิ่มใหม่ → อัปโหลด แล้วเปิดใช้งาน</li>
<li>WooCommerce → ตั้งค่า → การชำระเงิน → BIZHUB PAY ใส่ URL ระบบ (<code>${B}</code>), Secret key และ Webhook secret</li>
<li>ใน Dashboard ของ BIZHUB PAY ตั้ง Webhook URL เป็น <code>https://ร้านคุณ/?wc-api=bizhubpay</code></li></ol>
<p>ลูกค้ากดสั่งซื้อ → ไปหน้าชำระเงิน BIZHUB PAY → เมื่อได้ <code>payment.succeeded</code> ออเดอร์จะเปลี่ยนเป็น "กำลังดำเนินการ" อัตโนมัติ คืนเงินจากหน้าออเดอร์ใน WooCommerce ได้</p>

<h2 id="pos">POS API</h2>
<table><tr><th>Endpoint</th><th>ใช้ทำอะไร</th></tr>
<tr><td><span class="ep">GET</span>/<span class="ep post">POST</span><code>/v1/pos/products</code></td><td>สินค้า <code>{"name","priceSatang","costSatang"}</code></td></tr>
<tr><td><span class="ep post">POST</span><code>/v1/pos/orders</code></td><td>เปิดออเดอร์ <code>{"items":[{"productId","quantity"}]}</code></td></tr>
<tr><td><span class="ep post">POST</span><code>/v1/pos/orders/:id/confirm-cash</code></td><td>รับเงินสด</td></tr>
<tr><td><span class="ep post">POST</span><code>/v1/pos/expenses</code></td><td>บันทึกรายจ่าย <code>{"category","amountSatang"}</code></td></tr>
<tr><td><span class="ep">GET</span><code>/v1/pos/summary</code></td><td>สรุปยอดขาย ต้นทุน กำไร</td></tr></table>
</article></div>
${siteFooter(o)}`;
}

export async function docsRoutes(app: FastifyInstance, o: SiteOptions & { publicBaseUrl: string }) {
  app.get("/docs", async (_req, reply) =>
    reply.type("text/html; charset=utf-8").header("Content-Security-Policy", SITE_CSP).header("Cache-Control", "no-cache").send(docsPage(o, o.publicBaseUrl)));
}
