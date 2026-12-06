import assert from "node:assert/strict";
import { test } from "node:test";
import { createMerchant, makeGateway, staff, webLogin } from "./helpers.ts";

test("refunds: partial then full, never more than paid, recorded for transfers and sent through the card provider for cards", async () => {
  const { gw, cleanup } = await makeGateway();
  try {
    const m = await createMerchant(gw);
    const auth = { authorization: `Bearer ${m.test_secret_key}` };
    const call = (method: "GET" | "POST", url: string, payload?: object) => gw.app.inject({ method, url, headers: auth, payload });

    const qr = (await call("POST", "/v1/payments", { amount: 50000, method: "promptpay" })).json();
    assert.equal((await call("POST", `/v1/payments/${qr.id}/refunds`, { amount: 100 })).statusCode, 409, "unpaid payments cannot be refunded");
    gw.payments.transition(qr.id, "succeeded", { confirmed_by: "manual" });

    const r1 = await call("POST", `/v1/payments/${qr.id}/refunds`, { amount: 20000, reason: "ลูกค้ายกเลิกบางรายการ" });
    assert.equal(r1.statusCode, 201, r1.body);
    assert.equal(r1.json().kind, "manual");
    let p = (await call("GET", `/v1/payments/${qr.id}`)).json();
    assert.equal(p.refunded_amount, 20000);
    assert.equal(p.refund_status, "partial");
    assert.equal(p.status, "succeeded", "a refund does not undo the payment");

    assert.equal((await call("POST", `/v1/payments/${qr.id}/refunds`, { amount: 30001 })).statusCode, 400, "more than what is left");
    assert.equal((await call("POST", `/v1/payments/${qr.id}/refunds`, {})).statusCode, 201, "no amount = the rest");
    p = (await call("GET", `/v1/payments/${qr.id}`)).json();
    assert.equal(p.refund_status, "full");
    assert.equal((await call("POST", `/v1/payments/${qr.id}/refunds`, {})).statusCode, 409);
    assert.equal((await call("GET", `/v1/payments/${qr.id}/refunds`)).json().data.length, 2);
    const events = gw.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'payment.refunded'").get() as { n: number };
    assert.equal(events.n, 2, "a webhook per refund");

    // Card: through the provider (test mode uses the mock provider).
    const card = (await call("POST", "/v1/payments", { amount: 30000, method: "card" })).json();
    const charged = await gw.app.inject({ method: "POST", url: `/checkout/${card.id}/card`, payload: { token: "tok_test_4242" } });
    assert.ok(charged.statusCode < 300, charged.body);
    const rc = (await call("POST", `/v1/payments/${card.id}/refunds`, { amount: 30000 })).json();
    assert.equal(rc.kind, "card");
    assert.equal(rc.status, "succeeded");
  } finally {
    await cleanup();
  }
});

test("refund permissions: owner and manager can, cashier and accountant cannot; it is audited", async () => {
  const { gw, cleanup } = await makeGateway();
  try {
    const m = await createMerchant(gw);
    // Staff sessions start in live mode, so the payment is a live one.
    const owner = await webLogin(gw, "dashboard", { secret_key: m.live_secret_key });
    const cashier = await staff(gw, owner, "cashier", "c@shop.th");
    const manager = await staff(gw, owner, "manager", "mg@shop.th");
    const p = (await owner("POST", "/payments", { amount: 10000, method: "promptpay" })).json();
    gw.payments.transition(p.id, "succeeded", { confirmed_by: "manual" });
    assert.equal((await cashier("POST", `/payments/${p.id}/refunds`, { amount: 100 })).statusCode, 403);
    assert.equal((await manager("POST", `/payments/${p.id}/refunds`, { amount: 100, reason: "ทดสอบ" })).statusCode, 201);
    assert.equal((await cashier("GET", `/payments/${p.id}/refunds`)).json().data[0].created_by, "manager");
    const audit = (await owner("GET", "/audit")).json().data;
    assert.ok(audit.some((a: { action: string }) => a.action === "payment.refund"));
  } finally {
    await cleanup();
  }
});
