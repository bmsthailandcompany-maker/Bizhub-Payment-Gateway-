import assert from "node:assert/strict";
import { test } from "node:test";
import { makeGateway } from "./helpers.ts";

test("terms of service and status pages are public; status hides internals", async () => {
  const { gw, cleanup } = await makeGateway();
  try {
    const terms = await gw.app.inject({ method: "GET", url: "/terms" });
    assert.equal(terms.statusCode, 200);
    assert.match(terms.body, /เงื่อนไขการใช้บริการ/);
    assert.match(terms.body, /ไม่รับ ไม่ถือ และไม่โอนเงินแทนร้านค้า/);
    const html = await gw.app.inject({ method: "GET", url: "/status" });
    assert.equal(html.statusCode, 200);
    assert.match(html.body, /ทุกระบบทำงานปกติ/);
    const json = (await gw.app.inject({ method: "GET", url: "/status.json" })).json();
    assert.equal(json.status, "operational");
    assert.ok(json.components.every((c: { name: string; ok: boolean }) => !/MB|webhook|disk/i.test(c.name)), "no internal details");
  } finally {
    await cleanup();
  }
});

test("operators are emailed when something breaks and again when it recovers, without repeats", async () => {
  const { gw, cleanup } = await makeGateway({}, {
    email: { provider: "resend", from: "x <a@b.th>", resendApiKey: "re" },
    opsAlertEmails: ["ops@bizhubpay.com"],
    workerIntervalMs: 5000,
  });
  try {
    const outbox = () => gw.db.prepare("SELECT to_addr, subject FROM email_outbox WHERE kind = 'ops_alert' ORDER BY created_at").all() as { to_addr: string; subject: string }[];
    assert.deepEqual(gw.health.watch(true), [], "all fine at start");
    // Background jobs stop running.
    (gw.health as unknown as { lastJobsAt: number }).lastJobsAt = Date.now() - 10 * 60_000;
    assert.deepEqual(gw.health.watch(true), ["jobs"]);
    assert.deepEqual(gw.health.watch(true), [], "not repeated right away");
    assert.equal((await gw.app.inject({ method: "GET", url: "/status.json" })).json().status, "degraded");
    gw.health.jobsRan();
    assert.deepEqual(gw.health.watch(true), ["jobs"], "recovery notice");
    const mails = outbox();
    assert.equal(mails.length, 2);
    assert.equal(mails[0]!.to_addr, "ops@bizhubpay.com");
    assert.match(mails[0]!.subject, /มีปัญหา/);
    assert.match(mails[1]!.subject, /กลับมาปกติ/);
  } finally {
    await cleanup();
  }
});
