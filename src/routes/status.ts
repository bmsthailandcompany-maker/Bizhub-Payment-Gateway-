import type { FastifyInstance } from "fastify";
import type { HealthService } from "../services/health.ts";

/** Public status page: whether the gateway works right now, without internal details. */
export async function statusRoutes(app: FastifyInstance, opts: { health: HealthService }) {
  app.get("/status.json", async (_req, reply) => reply.header("Cache-Control", "no-store").send(opts.health.summary()));
  app.get("/status", async (_req, reply) => {
    const s = opts.health.summary();
    const ok = s.status === "operational";
    const rows = s.components
      .map((c) => `<li><span class="dot ${c.ok ? "ok" : "bad"}"></span>${c.name}<b>${c.ok ? "ปกติ" : "มีปัญหา"}</b></li>`)
      .join("");
    const time = new Date(s.checked_at).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "medium" });
    return reply
      .type("text/html; charset=utf-8")
      .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'")
      .header("Cache-Control", "no-store")
      .send(`<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="60"><title>สถานะระบบ · BIZHUB PAY</title>
<style>body{margin:0;font:16px/1.6 system-ui,"Noto Sans Thai",sans-serif;color:#0b2552;background:#eef5ff}main{max-width:560px;margin:0 auto;padding:32px 16px}
.head{display:flex;gap:12px;align-items:center}.head img{border-radius:14px}h1{font-size:22px;margin:0}.banner{margin:20px 0;padding:16px 18px;border-radius:14px;font-weight:700;color:#fff;background:${ok ? "#067647" : "#b54708"}}
ul{list-style:none;margin:0;padding:0;background:#fff;border:1px solid #dbe6f5;border-radius:14px}li{display:flex;align-items:center;gap:10px;padding:14px 16px;border-top:1px solid #eef2f8}li:first-child{border-top:0}
li b{margin-left:auto;font-weight:600}.dot{width:10px;height:10px;border-radius:50%}.dot.ok{background:#12b76a}.dot.bad{background:#f79009}p{color:#5b6b85;font-size:13px}
@media(prefers-color-scheme:dark){body{background:#0f1420;color:#e7ecf5}ul{background:#171d2b;border-color:#28324a}li{border-color:#28324a}}</style></head>
<body><main><div class="head"><img src="/assets/icon-192.png" alt="" width="48" height="48"><h1>สถานะระบบ BIZHUB PAY</h1></div>
<div class="banner">${ok ? "✓ ทุกระบบทำงานปกติ" : "! บางระบบกำลังมีปัญหา ทีมงานได้รับแจ้งแล้ว"}</div>
<ul>${rows}</ul>
<p>ตรวจล่าสุด ${time} · หน้านี้อัปเดตเองทุก 1 นาที · ระหว่างที่ระบบมีปัญหา ลูกค้ายังโอนเงินเข้าบัญชีร้านได้ตามปกติ</p>
</main></body></html>`);
  });
}
