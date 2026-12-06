import fs from "node:fs";
import type { Db } from "../db.ts";
import { now } from "../db.ts";
import { type EmailService, renderEmail } from "./email.ts";
import type { MaintenanceService } from "./maintenance.ts";

export interface HealthCheck {
  key: "database" | "disk" | "backup" | "offsite_backup" | "jobs" | "email" | "webhooks";
  ok: boolean;
  detail: string;
}

/** What visitors see on /status: no internals, just whether each part works. */
const PUBLIC_LABEL: Record<HealthCheck["key"], string | null> = {
  database: "ระบบรับชำระเงิน",
  jobs: "งานเบื้องหลัง (หมดอายุรายการ, ตรวจสลิปซ้ำ)",
  email: "การส่งอีเมล",
  webhooks: null,
  disk: null,
  backup: "การสำรองข้อมูล",
  offsite_backup: null,
};

const ALERT_REPEAT_MS = 6 * 3600_000;

/**
 * Watches the parts of the gateway that can quietly break while the web server still answers, and
 * emails the operators when one does (and again when it recovers). A server that is down entirely
 * cannot report itself: an outside uptime check on /health covers that.
 */
export class HealthService {
  private lastJobsAt = Date.now();
  private alerted = new Map<string, number>();

  constructor(
    private readonly db: Db,
    private readonly opts: { dataDir: string; backupIntervalHours: number; workerIntervalMs: number; alertTo: () => string[] },
    private readonly maintenance: MaintenanceService,
    private readonly email: EmailService,
  ) {}

  /** Called after each round of background jobs. */
  jobsRan(): void {
    this.lastJobsAt = Date.now();
  }

  checks(): HealthCheck[] {
    const out: HealthCheck[] = [];
    try {
      this.db.prepare("SELECT COUNT(*) FROM merchants").get();
      out.push({ key: "database", ok: true, detail: "ok" });
    } catch (err) {
      out.push({ key: "database", ok: false, detail: "อ่านฐานข้อมูลไม่ได้: " + String((err as Error).message).slice(0, 120) });
    }

    if (this.opts.dataDir !== ":memory:") {
      try {
        const s = fs.statfsSync(this.opts.dataDir);
        const freeRatio = s.bavail / s.blocks;
        const freeMb = Math.round((s.bavail * s.bsize) / 1048576);
        out.push({ key: "disk", ok: freeRatio >= 0.1 && freeMb >= 100, detail: `พื้นที่ว่าง ${freeMb} MB (${Math.round(freeRatio * 100)}%)` });
      } catch {
        /* not measurable here */
      }
    }

    if (this.opts.backupIntervalHours > 0) {
      const last = this.maintenance.lastBackupAt;
      const ageH = last ? (Date.now() - last) / 3600_000 : Infinity;
      out.push({
        key: "backup",
        ok: ageH <= this.opts.backupIntervalHours * 2 + 1,
        detail: last ? `สำรองล่าสุด ${Math.round(ageH)} ชั่วโมงก่อน` : "ยังไม่เคยสำรองข้อมูล",
      });
    }
    if (this.maintenance.lastOffsiteError) {
      out.push({ key: "offsite_backup", ok: false, detail: "ส่งไฟล์สำรองไปเก็บนอกเครื่องไม่สำเร็จ: " + this.maintenance.lastOffsiteError.slice(0, 160) });
    }

    if (this.opts.workerIntervalMs > 0) {
      const idle = Date.now() - this.lastJobsAt;
      out.push({ key: "jobs", ok: idle < Math.max(60_000, this.opts.workerIntervalMs * 20), detail: `ทำงานล่าสุด ${Math.round(idle / 1000)} วินาทีก่อน` });
    }

    if (this.email.enabled) {
      const r = this.db
        .prepare("SELECT COUNT(*) AS failed FROM email_outbox WHERE (status = 'failed' OR (status = 'pending' AND attempts >= 3)) AND created_at > ?")
        .get(new Date(Date.now() - 24 * 3600_000).toISOString()) as { failed: number };
      out.push({ key: "email", ok: r.failed === 0, detail: r.failed ? `ส่งอีเมลไม่สำเร็จ ${r.failed} ฉบับใน 24 ชั่วโมง` : "ok" });
    }

    const wh = this.db
      .prepare("SELECT COUNT(*) AS failed, COUNT(DISTINCT merchant_id) AS shops FROM webhook_deliveries WHERE status = 'failed' AND updated_at > ?")
      .get(new Date(Date.now() - 24 * 3600_000).toISOString()) as { failed: number; shops: number };
    // One shop's broken endpoint is that shop's problem; many shops failing at once points at us.
    out.push({ key: "webhooks", ok: wh.shops < 3, detail: `webhook ล้มเหลว ${wh.failed} ครั้ง จาก ${wh.shops} ร้าน ใน 24 ชั่วโมง` });
    return out;
  }

  /** Public summary for /status. */
  summary(): { status: "operational" | "degraded"; components: { name: string; ok: boolean }[]; checked_at: string } {
    const checks = this.checks();
    const components = checks.filter((c) => PUBLIC_LABEL[c.key]).map((c) => ({ name: PUBLIC_LABEL[c.key]!, ok: c.ok }));
    return { status: checks.every((c) => c.ok) ? "operational" : "degraded", components, checked_at: now() };
  }

  /** Emails operators about new problems and recoveries. Returns the keys alerted this time. */
  private lastWatch = 0;

  watch(force = false): string[] {
    // Background jobs run every few seconds; looking once a minute is plenty.
    if (!force && Date.now() - this.lastWatch < 60_000) return [];
    this.lastWatch = Date.now();
    if (!this.opts.alertTo().length) return [];
    const sent: string[] = [];
    for (const c of this.checks()) {
      const since = this.alerted.get(c.key);
      if (!c.ok && (since === undefined || Date.now() - since > ALERT_REPEAT_MS)) {
        this.alerted.set(c.key, Date.now());
        this.send(`⚠️ BIZHUB PAY: ${PUBLIC_LABEL[c.key] ?? c.key} มีปัญหา`, [c.detail, "ระบบจะแจ้งอีกครั้งเมื่อกลับมาปกติ"]);
        sent.push(c.key);
      } else if (c.ok && since !== undefined) {
        this.alerted.delete(c.key);
        this.send(`✅ BIZHUB PAY: ${PUBLIC_LABEL[c.key] ?? c.key} กลับมาปกติแล้ว`, [c.detail]);
        sent.push(c.key);
      }
    }
    return sent;
  }

  private send(title: string, lines: string[]): void {
    for (const to of this.opts.alertTo()) this.email.queue(to, "ops_alert", renderEmail({ title, lines: [...lines, `เวลา ${new Date().toLocaleString("th-TH", { timeZone: "Asia/Bangkok" })}`] }));
  }
}
