import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AccountService } from "../services/account.ts";
import { PaymentError } from "../services/payments.ts";
import { LoginLimiter } from "../services/sessions.ts";
import { appShell, csrfOk, pageHeaders } from "./web-session.ts";

/**
 * Pages and endpoints reached from emailed links: forgot / reset password (also used by staff
 * invitations) and email verification. Works for shop staff and admin accounts alike.
 */
export async function accountRoutes(app: FastifyInstance, opts: { account: AccountService }) {
  const { account } = opts;
  // Its own counter: asking for reset links must never lock anyone out of signing in.
  const limiter = new LoginLimiter();

  app.post("/account/api/forgot", async (req) => {
    if (!csrfOk(req)) throw new PaymentError(403, "forbidden", "Missing header");
    const { email } = z.object({ email: z.string().trim().toLowerCase().email().max(200) }).parse(req.body);
    const key = `${req.ip}|forgot:${email}`;
    if (limiter.blocked(key)) throw new PaymentError(429, "too_many_attempts", "ขอลิงก์บ่อยเกินไป กรุณารอ 15 นาทีแล้วลองใหม่");
    limiter.fail(key);
    account.requestReset(email);
    return {
      ok: true,
      email_enabled: account.email.enabled,
      message: account.email.enabled
        ? "ถ้ามีบัญชีที่ใช้อีเมลนี้ เราได้ส่งลิงก์ตั้งรหัสผ่านใหม่ไปแล้ว (ใช้ได้ 30 นาที) กรุณาตรวจกล่องจดหมายและโฟลเดอร์สแปม"
        : "ระบบยังไม่ได้เปิดการส่งอีเมล กรุณาติดต่อผู้ดูแลร้านหรือผู้ดูแลระบบเพื่อรีเซ็ตรหัสผ่าน",
    };
  });

  app.get("/reset-password", async (_req, reply) => pageHeaders(reply).send(appShell("ตั้งรหัสผ่านใหม่ · BIZHUB PAY", "reset.js")));

  app.post("/account/api/reset", async (req) => {
    if (!csrfOk(req)) throw new PaymentError(403, "forbidden", "Missing header");
    const { token, password } = z.object({ token: z.string().min(20).max(100), password: z.string().min(1).max(200) }).parse(req.body);
    const { scope } = await account.completeReset(token, password);
    return { ok: true, scope };
  });

  app.get("/verify-email", async (req, reply) => {
    const { token } = z.object({ token: z.string().max(100).default("") }).parse(req.query);
    try {
      account.verifyEmail(token);
      return reply.redirect("/dashboard?email_verified=1");
    } catch {
      return reply.redirect("/dashboard?email_verified=0");
    }
  });
}
