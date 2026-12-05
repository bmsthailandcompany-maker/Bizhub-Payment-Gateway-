import assert from "node:assert/strict";
import { test } from "node:test";
import { renderEmail } from "../src/services/email.ts";
import { ADMIN, createMerchant, makeGateway, staff, webLogin } from "./helpers.ts";

const H = { "content-type": "application/json", "x-requested-with": "bizhub-web" };
type Mail = { to: string[]; subject: string; html: string; text: string };

/** A gateway whose outgoing mail goes to an in-memory Resend stand-in. */
async function setup(resendStatus = 200) {
  const mails: Mail[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (String(url) === "https://api.resend.com/emails") {
      if (resendStatus !== 200) return new Response("boom", { status: resendStatus });
      mails.push(JSON.parse(String(init!.body)));
      return new Response(JSON.stringify({ id: "x" }), { status: 200 });
    }
    return new Response("ok");
  }) as unknown as typeof fetch;
  const { gw, cleanup } = await makeGateway({ fetchImpl }, {
    signupEnabled: true,
    email: { provider: "resend", from: "BIZHUB PAY <no-reply@bizhubpay.com>", resendApiKey: "re_test" },
  });
  const flush = async () => { await gw.email.processDue(); };
  const link = (m: Mail) => m.text.match(/https:\/\/pay\.example\.com(\/[^\s]+)/)![1];
  const tokenOf = (m: Mail) => new URL("https://x" + link(m)).searchParams.get("token")!;
  return { gw, cleanup, mails, flush, link, tokenOf };
}

test("forgot password: a one-time 30-minute link, no account enumeration, other sessions signed out", async () => {
  const { gw, cleanup, mails, flush, tokenOf } = await setup();
  try {
    const m = await createMerchant(gw);
    const owner = await webLogin(gw, "dashboard", { secret_key: m.live_secret_key });
    const mgr = await staff(gw, owner, "manager", "mgr@shop.th");
    await flush();
    mails.length = 0;

    const ask = (email: string) => gw.app.inject({ method: "POST", url: "/account/api/forgot", headers: H, payload: { email } });
    const known = await ask("MGR@shop.th");
    const unknown = await ask("nobody@shop.th");
    assert.equal(known.statusCode, 200);
    assert.deepEqual(known.json(), unknown.json(), "same answer whether or not the account exists");
    await flush();
    assert.equal(mails.length, 1);
    assert.deepEqual(mails[0].to, ["mgr@shop.th"]);
    assert.match(mails[0].subject, /ตั้งรหัสผ่านใหม่/);

    const token = tokenOf(mails[0]);
    const reset = (password: string, t = token) => gw.app.inject({ method: "POST", url: "/account/api/reset", headers: H, payload: { token: t, password } });
    assert.equal((await reset("short")).statusCode, 400, "weak password refused, link still usable");
    const ok = await reset("NewPassw0rd");
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().scope, "merchant");
    assert.equal((await reset("AnotherPassw0rd")).statusCode, 400, "single use");
    assert.equal((await mgr("GET", "/me")).statusCode, 401, "old sessions signed out");
    await webLogin(gw, "dashboard", { email: "mgr@shop.th", password: "NewPassw0rd" });

    // A newer link replaces an older one; expired links fail.
    await ask("mgr@shop.th"); await ask("mgr@shop.th"); await flush();
    const [older, newer] = mails.slice(-2).map(tokenOf);
    assert.equal((await reset("Passw0rdOld", older)).statusCode, 400);
    gw.db.prepare("UPDATE auth_tokens SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    assert.equal((await reset("Passw0rdNew", newer)).statusCode, 400);

    // Asking repeatedly is limited, but never locks the account out of signing in.
    for (let i = 0; i < 6; i++) await ask("mgr@shop.th");
    assert.equal((await ask("mgr@shop.th")).statusCode, 429);
    await webLogin(gw, "dashboard", { email: "mgr@shop.th", password: "NewPassw0rd" });
  } finally {
    await cleanup();
  }
});

test("new staff and admins get an invitation link to choose their own password", async () => {
  const { gw, cleanup, mails, flush, link } = await setup();
  try {
    const m = await createMerchant(gw, "ร้านกาแฟ");
    const owner = await webLogin(gw, "dashboard", { secret_key: m.live_secret_key });
    await owner("POST", "/users", { email: "cashier@shop.th", name: "Ploy", role: "cashier" });
    const root = await webLogin(gw, "admin", { admin_token: ADMIN });
    await root("POST", "/admins", { email: "ops@bizhubpay.com", name: "Ops", role: "operator" });
    await flush();
    const invite = mails.find((x) => x.to[0] === "cashier@shop.th")!;
    assert.match(invite.subject, /ร้านกาแฟ/);
    assert.match(link(invite), /^\/reset-password\?token=/);
    const res = await gw.app.inject({ method: "POST", url: "/account/api/reset", headers: H, payload: { token: new URL("https://x" + link(invite)).searchParams.get("token"), password: "Cashier2026" } });
    assert.equal(res.statusCode, 200);
    await webLogin(gw, "dashboard", { email: "cashier@shop.th", password: "Cashier2026" });
    assert.ok(mails.some((x) => x.to[0] === "ops@bizhubpay.com"));
    assert.equal((await gw.app.inject({ method: "GET", url: "/reset-password" })).statusCode, 200);
  } finally {
    await cleanup();
  }
});

test("signup sends a verification email; KYC cannot be submitted until it is confirmed; review result is emailed", async () => {
  const { gw, cleanup, mails, flush, link } = await setup();
  try {
    const res = await gw.app.inject({ method: "POST", url: "/signup/api", headers: H,
      payload: { business_name: "ร้านใหม่", contact_name: "สมหญิง", email: "new@shop.th", phone: "0812345678", password: "MyShop2026!", accept_terms: true } });
    assert.equal(res.statusCode, 201, res.body);
    const cookie = String(res.headers["set-cookie"]).split(";")[0]!;
    const call = (method: "GET" | "POST", url: string, payload?: object) =>
      gw.app.inject({ method, url: "/dashboard/api" + url, headers: { ...H, cookie }, payload });
    await flush();
    const verify = mails.find((x) => x.to[0] === "new@shop.th" && /ยืนยันอีเมล/.test(x.subject))!;
    assert.ok(verify);
    assert.equal((await call("GET", "/me")).json().user.email_verified, false);
    const blocked = await call("POST", "/kyc/submit", {});
    assert.equal(blocked.statusCode, 409, blocked.body);
    assert.equal(blocked.json().error.code, "email_not_verified");

    const v = await gw.app.inject({ method: "GET", url: link(verify) });
    assert.equal(v.statusCode, 302);
    assert.equal(v.headers.location, "/dashboard?email_verified=1");
    assert.equal((await call("GET", "/me")).json().user.email_verified, true);
    assert.equal((await gw.app.inject({ method: "GET", url: link(verify) })).headers.location, "/dashboard?email_verified=0", "single use");

    const merchantId = (await call("GET", "/me")).json().merchant.id;
    const root = await webLogin(gw, "admin", { admin_token: ADMIN });
    gw.db.prepare("UPDATE merchants SET kyc_status = 'submitted' WHERE id = ?").run(merchantId);
    assert.equal((await root("POST", `/merchants/${merchantId}/kyc-review`, { decision: "reject", note: "สำเนาบัตรไม่ชัด" })).statusCode, 200);
    await flush();
    const rejected = mails.find((x) => /ยังไม่ผ่าน/.test(x.subject))!;
    assert.match(rejected.text, /สำเนาบัตรไม่ชัด/);
  } finally {
    await cleanup();
  }
});

test("mail that fails to send is retried with backoff; without a provider nothing leaves the server", async () => {
  const failing = await setup(500);
  try {
    failing.gw.email.queue("a@b.th", "test", renderEmail({ title: "t", lines: ["x"] }));
    await failing.flush();
    const row = failing.gw.db.prepare("SELECT status, attempts, next_attempt_at FROM email_outbox").get() as { status: string; attempts: number; next_attempt_at: string };
    assert.equal(row.status, "pending");
    assert.equal(row.attempts, 1);
    assert.ok(row.next_attempt_at > new Date().toISOString(), "waits before retrying");
  } finally {
    await failing.cleanup();
  }

  const { gw, cleanup } = await makeGateway({}, { email: { provider: "log", from: "x", resendApiKey: null } });
  try {
    const r = await gw.app.inject({ method: "POST", url: "/account/api/forgot", headers: H, payload: { email: "x@y.th" } });
    assert.equal(r.json().email_enabled, false, "the page tells people to ask an admin instead");
  } finally {
    await cleanup();
  }
});

test("emails escape what users typed", () => {
  const m = renderEmail({ title: "<b>x</b>", lines: ['ร้าน "<script>"'], button: { label: "go", url: "https://a.b/?x=1&y=2" } });
  assert.doesNotMatch(m.html, /<script>|<b>x<\/b>/);
  assert.match(m.html, /x=1&amp;y=2/);
});
