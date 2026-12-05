import type { Db } from "../db.ts";
import { now } from "../db.ts";
import { newId } from "../ids.ts";

export interface EmailConfig {
  /** "resend" sends through the Resend HTTP API; "log" keeps mail in the outbox only (no provider set up). */
  provider: "resend" | "log";
  from: string;
  resendApiKey: string | null;
}

export function loadEmailConfig(env: NodeJS.ProcessEnv = process.env): EmailConfig {
  const key = env.RESEND_API_KEY || null;
  return { provider: key ? "resend" : "log", from: env.EMAIL_FROM || "BIZHUB PAY <no-reply@bizhubpay.com>", resendApiKey: key };
}

export interface EmailMessage {
  subject: string;
  html: string;
  text: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A plain, mobile-friendly Thai email: heading, paragraphs, an optional button and a footer note. */
export function renderEmail(o: { title: string; lines: string[]; button?: { label: string; url: string }; note?: string }): EmailMessage {
  const html = `<!doctype html><html lang="th"><body style="margin:0;background:#eef5ff;font-family:system-ui,'Noto Sans Thai',sans-serif;color:#0b2552">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" style="max-width:520px;background:#fff;border-radius:16px;padding:28px" cellpadding="0" cellspacing="0"><tr><td>
<div style="font-weight:800;font-size:18px;color:#075dcc;margin-bottom:18px">BIZHUB <span style="color:#ff8a00">PAY</span></div>
<h1 style="font-size:20px;margin:0 0 12px">${esc(o.title)}</h1>
${o.lines.map((l) => `<p style="margin:0 0 10px;line-height:1.6">${esc(l)}</p>`).join("")}
${o.button ? `<p style="margin:22px 0"><a href="${esc(o.button.url)}" style="display:inline-block;background:#075dcc;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px">${esc(o.button.label)}</a></p>
<p style="font-size:12px;color:#5b6b85;word-break:break-all">หรือคัดลอกลิงก์: ${esc(o.button.url)}</p>` : ""}
${o.note ? `<p style="font-size:12px;color:#5b6b85;margin-top:18px">${esc(o.note)}</p>` : ""}
</td></tr></table>
<p style="font-size:11px;color:#8090a8">อีเมลนี้ส่งอัตโนมัติจาก BIZHUB PAY กรุณาอย่าตอบกลับ</p>
</td></tr></table></body></html>`;
  const text = [o.title, "", ...o.lines, ...(o.button ? ["", `${o.button.label}: ${o.button.url}`] : []), ...(o.note ? ["", o.note] : [])].join("\n");
  return { subject: o.title, html, text };
}

const BACKOFF_MIN = [1, 5, 15, 60, 180, 720];

/**
 * Outgoing mail goes into an outbox first (so a slow or failing provider never breaks the request that
 * caused it) and the background job sends it, retrying with backoff.
 */
export class EmailService {
  constructor(
    private readonly db: Db,
    readonly config: EmailConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** Whether mail actually leaves the server; features that depend on mail arriving check this. */
  get enabled(): boolean {
    return this.config.provider !== "log";
  }

  queue(to: string, kind: string, msg: EmailMessage): void {
    this.db
      .prepare(
        `INSERT INTO email_outbox (id, to_addr, subject, html, text, kind, status, next_attempt_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(newId("eml"), to, msg.subject, msg.html, msg.text, kind, this.enabled ? "pending" : "not_sent", now(), now());
  }

  async processDue(limit = 20): Promise<number> {
    if (!this.enabled) return 0;
    const due = this.db
      .prepare("SELECT * FROM email_outbox WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY created_at LIMIT ?")
      .all(now(), limit) as { id: string; to_addr: string; subject: string; html: string; text: string; attempts: number }[];
    let sent = 0;
    for (const m of due) {
      try {
        await this.deliver(m.to_addr, m);
        this.db.prepare("UPDATE email_outbox SET status = 'sent', sent_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?").run(now(), m.id);
        sent++;
      } catch (err) {
        const attempts = m.attempts + 1;
        const wait = BACKOFF_MIN[attempts - 1];
        this.db
          .prepare("UPDATE email_outbox SET attempts = ?, last_error = ?, status = ?, next_attempt_at = ? WHERE id = ?")
          .run(attempts, String((err as Error).message).slice(0, 300), wait === undefined ? "failed" : "pending",
            new Date(Date.now() + (wait ?? 0) * 60_000).toISOString(), m.id);
      }
    }
    // Delivered mail holds sign-in links; keep it only briefly.
    this.db.prepare("DELETE FROM email_outbox WHERE status IN ('sent', 'failed', 'not_sent') AND created_at < ?").run(new Date(Date.now() - 7 * 86400_000).toISOString());
    return sent;
  }

  private async deliver(to: string, m: EmailMessage): Promise<void> {
    const res = await this.fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${this.config.resendApiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: this.config.from, to: [to], subject: m.subject, html: m.html, text: m.text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  }
}
