import { passwordProblem } from "../auth/passwords.ts";
import { merchantCan, type MerchantRole } from "../auth/permissions.ts";
import type { Db } from "../db.ts";
import { now, tx } from "../db.ts";
import { newId, randomToken, sha256 } from "../ids.ts";
import type { InvoiceRow } from "./billing.ts";
import { type EmailService, renderEmail } from "./email.ts";
import type { MerchantRow } from "./merchants.ts";
import { PaymentError } from "./payments.ts";
import type { SessionService } from "./sessions.ts";
import type { UserRow, UserScope, UserService } from "./users.ts";

export type TokenPurpose = "reset" | "invite" | "verify";

const TTL_MIN: Record<TokenPurpose, number> = { reset: 30, invite: 72 * 60, verify: 7 * 24 * 60 };
const TABLE: Record<UserScope, string> = { merchant: "merchant_users", admin: "admin_users" };
const baht = (satang: number) => "฿" + (satang / 100).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Everything that reaches people by email: password reset, staff invitations, email verification,
 * and notices about their shop (verification result, new invoice). Links carry one-time tokens that
 * are stored only as hashes.
 */
export class AccountService {
  constructor(
    private readonly db: Db,
    private readonly users: UserService,
    private readonly sessions: SessionService,
    readonly email: EmailService,
    private readonly baseUrl: string,
  ) {}

  private issue(purpose: TokenPurpose, scope: UserScope, userId: string): string {
    const token = randomToken(32);
    tx(this.db, () => {
      // Only the newest link of a kind works.
      this.db.prepare("UPDATE auth_tokens SET used_at = ? WHERE user_id = ? AND scope = ? AND purpose = ? AND used_at IS NULL").run(now(), userId, scope, purpose);
      this.db
        .prepare("INSERT INTO auth_tokens (id, token_hash, purpose, scope, user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(newId("tok"), sha256(token), purpose, scope, userId, new Date(Date.now() + TTL_MIN[purpose] * 60_000).toISOString(), now());
    });
    return token;
  }

  /** Marks a token used and returns who it belongs to; refuses unknown, used and expired tokens. */
  private consume(token: string, purposes: TokenPurpose[]): { scope: UserScope; user: UserRow; purpose: TokenPurpose } {
    const row = this.db.prepare("SELECT * FROM auth_tokens WHERE token_hash = ?").get(sha256(token)) as
      | { id: string; purpose: TokenPurpose; scope: UserScope; user_id: string; expires_at: string; used_at: string | null }
      | undefined;
    const invalid = new PaymentError(400, "invalid_link", "ลิงก์นี้ใช้ไม่ได้หรือหมดอายุแล้ว กรุณาขอลิงก์ใหม่");
    if (!row || row.used_at || row.expires_at < now() || !purposes.includes(row.purpose)) throw invalid;
    const user = this.users.get(row.scope, row.user_id);
    if (!user || user.active !== 1) throw invalid;
    const claimed = this.db.prepare("UPDATE auth_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL").run(now(), row.id);
    if (claimed.changes !== 1) throw invalid;
    return { scope: row.scope, user, purpose: row.purpose };
  }

  private link(path: string, token: string) {
    return `${this.baseUrl}${path}?token=${encodeURIComponent(token)}`;
  }

  /** Always succeeds from the caller's view, so it never reveals whether an email has an account. */
  requestReset(email: string): void {
    for (const scope of ["merchant", "admin"] as UserScope[]) {
      const u = this.users.findByEmail(scope, email);
      if (!u || u.active !== 1) continue;
      const url = this.link("/reset-password", this.issue("reset", scope, u.id));
      this.email.queue(u.email, "password_reset", renderEmail({
        title: "ตั้งรหัสผ่านใหม่ BIZHUB PAY",
        lines: [`สวัสดีคุณ ${u.name}`, `มีคำขอตั้งรหัสผ่านใหม่สำหรับบัญชี ${scope === "admin" ? "ผู้ดูแลระบบ" : "ร้านค้า"} ของคุณ กดปุ่มด้านล่างภายใน 30 นาที`],
        button: { label: "ตั้งรหัสผ่านใหม่", url },
        note: "ถ้าคุณไม่ได้ขอ ไม่ต้องทำอะไร รหัสผ่านเดิมยังใช้ได้ตามปกติ",
      }));
    }
  }

  /** Sets a new password from a reset or invitation link, then signs the account out everywhere. */
  async completeReset(token: string, password: string): Promise<{ scope: UserScope }> {
    // A password that would be refused must not use up the link.
    const problem = passwordProblem(password);
    if (problem) throw new PaymentError(400, "weak_password", problem);
    const { scope, user } = this.consume(token, ["reset", "invite"]);
    await this.users.setPassword(scope, user.id, password);
    // Following an emailed link proves the address works.
    this.db.prepare(`UPDATE ${TABLE[scope]} SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?`).run(now(), user.id);
    this.sessions.endForUser(user.id);
    return { scope };
  }

  /** New staff get a link to choose their own password (the temporary password still works too). */
  invite(scope: UserScope, user: { id: string; email: string; name: string }, shopName: string | null): void {
    const url = this.link("/reset-password", this.issue("invite", scope, user.id));
    this.email.queue(user.email, "invite", renderEmail({
      title: shopName ? `คุณได้รับเชิญเข้าใช้ BIZHUB PAY ของ ${shopName}` : "คุณได้รับเชิญเป็นผู้ดูแล BIZHUB PAY",
      lines: [`สวัสดีคุณ ${user.name}`, "กดปุ่มด้านล่างเพื่อตั้งรหัสผ่านของคุณเอง ลิงก์ใช้ได้ 3 วัน", `เข้าสู่ระบบด้วยอีเมล ${user.email}`],
      button: { label: "ตั้งรหัสผ่านและเริ่มใช้งาน", url },
    }));
  }

  sendVerification(scope: UserScope, user: { id: string; email: string; name: string }): void {
    const url = this.link("/verify-email", this.issue("verify", scope, user.id));
    this.email.queue(user.email, "verify", renderEmail({
      title: "ยืนยันอีเมลของคุณ",
      lines: [`สวัสดีคุณ ${user.name}`, "กดปุ่มด้านล่างเพื่อยืนยันว่าอีเมลนี้เป็นของคุณ ลิงก์ใช้ได้ 7 วัน"],
      button: { label: "ยืนยันอีเมล", url },
    }));
  }

  verifyEmail(token: string): void {
    const { scope, user } = this.consume(token, ["verify"]);
    this.db.prepare(`UPDATE ${TABLE[scope]} SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?`).run(now(), user.id);
  }

  emailVerified(scope: UserScope, userId: string): boolean {
    const row = this.db.prepare(`SELECT email_verified_at FROM ${TABLE[scope]} WHERE id = ?`).get(userId) as { email_verified_at: string | null } | undefined;
    return Boolean(row?.email_verified_at);
  }

  private shopStaff(merchantId: string, perm: "users.manage" | "billing.view"): { email: string; name: string }[] {
    const rows = this.db.prepare("SELECT email, name, role FROM merchant_users WHERE merchant_id = ? AND active = 1").all(merchantId) as {
      email: string; name: string; role: MerchantRole;
    }[];
    return rows.filter((r) => merchantCan(r.role, perm));
  }

  notifyKyc(m: MerchantRow, decision: "approve" | "reject", note: string | null): void {
    for (const u of this.shopStaff(m.id, "users.manage")) {
      this.email.queue(u.email, "kyc_" + decision, decision === "approve"
        ? renderEmail({
            title: `ร้าน ${m.name} พร้อมรับเงินจริงแล้ว 🎉`,
            lines: [`สวัสดีคุณ ${u.name}`, "เอกสารยืนยันตัวตนผ่านการตรวจแล้ว ร้านของคุณเปิดใช้โหมดรับเงินจริงได้ทันที"],
            button: { label: "ไปที่ Dashboard", url: `${this.baseUrl}/dashboard` },
          })
        : renderEmail({
            title: `เอกสารของร้าน ${m.name} ยังไม่ผ่านการตรวจ`,
            lines: [`สวัสดีคุณ ${u.name}`, ...(note ? [`เหตุผล: ${note}`] : []), "แก้ไขข้อมูลหรือแนบเอกสารใหม่ แล้วส่งตรวจอีกครั้งได้ที่เมนู \"เปิดรับเงินจริง\""],
            button: { label: "แก้ไขและส่งตรวจใหม่", url: `${this.baseUrl}/dashboard` },
          }));
    }
  }

  notifyInvoice(inv: InvoiceRow, m: MerchantRow): void {
    const due = new Date(inv.due_at).toLocaleDateString("th-TH", { dateStyle: "long", timeZone: "Asia/Bangkok" });
    for (const u of this.shopStaff(m.id, "billing.view")) {
      this.email.queue(u.email, "invoice", renderEmail({
        title: `ใบแจ้งหนี้ ${inv.number} · ${baht(inv.total)}`,
        lines: [`สวัสดีคุณ ${u.name}`, `ค่าบริการ BIZHUB PAY ของร้าน ${m.name} รอบ ${inv.period} ยอดรวม ${baht(inv.total)} (รวม VAT)`, `ครบกำหนดชำระ ${due}`],
        button: { label: "ดูใบแจ้งหนี้และชำระเงิน", url: `${this.baseUrl}/dashboard` },
      }));
    }
  }
}
