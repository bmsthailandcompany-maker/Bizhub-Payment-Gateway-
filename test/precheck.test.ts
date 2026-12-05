import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { amountsIn, findName, nameKey, parseSlipQr, type PrecheckReport, precheckSlip, stopOcr } from "../src/slip/precheck.ts";

const slip = fs.readFileSync(path.join(import.meta.dirname, "fixtures", "slip-kbank.jpg"));
after(() => stopOcr());

test("the QR on a Thai bank slip gives the transaction reference and sending bank; a bad checksum is refused", () => {
  const good = "0039010600000102030040318016338A1B2C3D4E5F65102TH910472CB";
  assert.deepEqual(parseSlipQr(good), { transRef: "016338A1B2C3D4E5F6", bankCode: "004", bankName: "กสิกรไทย" });
  assert.equal(parseSlipQr(good.slice(0, -1) + "0"), null, "edited QR");
  assert.equal(parseSlipQr("00020101021129370016A000000677010111"), null, "a PromptPay payment QR is not a slip");
});

test("names match the way slips print them, despite OCR dropping marks and mixing look-alike letters", () => {
  assert.equal(nameKey("บริษัท บิสซิเนส แมทชิ่ง ซูโลชั่น (ไทยแลนด์) จำกัด"), nameKey("บจก. บิสซิเนส แมทชิ่ง ซ"));
  // What OCR actually returned for the fixture slip.
  const ocr = "จาก ฉิตศักคิ์\nนาย ธนตศกด ก.\nไปยัง บจก. บิสซิเนส แมทซิ่ง ซ\nจํานวน: 1,500.00 บาท\nค่าธรรมเนียม: 0.00 บาท";
  assert.equal(findName("ธนิตศักดิ์ ก่อภพโพธิพงศ์", ocr), "found");
  assert.equal(findName("บริษัท บิสซิเนส แมทชิ่ง ซูโลชั่น (ไทยแลนด์) จำกัด", ocr), "found");
  assert.equal(findName("สมหญิง ใจดี", ocr), "not_found");
  assert.equal(findName(null, ocr), "unknown");
  assert.deepEqual(amountsIn(ocr), [150000]);
  assert.deepEqual(amountsIn("จำนวน ๑,๒๓๔.๕๐ บาท"), [123450], "Thai digits");
});

test("a real slip image: QR read, amount and both names found by OCR", { timeout: 60_000 }, async () => {
  const r = await precheckSlip(slip, "image/jpeg", {
    amount: 150000,
    receiverNames: ["บริษัท บิสซิเนส แมทชิ่ง ซูโลชั่น (ไทยแลนด์) จำกัด"],
    senderName: "ธนิตศักดิ์ ก่อภพโพธิพงศ์",
  });
  assert.equal(r.qr, "ok");
  assert.equal(r.trans_ref, "016338A1B2C3D4E5F6");
  assert.equal(r.sending_bank, "กสิกรไทย");
  assert.equal(r.ocr, "ok");
  assert.equal(r.amount, "found");
  assert.equal(r.receiver, "found");
  assert.equal(r.sender, "found");

  const wrong = await precheckSlip(slip, "image/jpeg", { amount: 99900, receiverNames: ["ร้านอื่น จำกัด"], senderName: "สมหญิง ใจดี" });
  assert.equal(wrong.amount, "not_found");
  assert.equal(wrong.receiver, "not_found");
  assert.equal(wrong.sender, "not_found");
});

test("live payments without a provider: the pre-check report reaches staff, never approves, and blocks a reused slip", async () => {
  const { createMerchant, makeGateway, webLogin } = await import("./helpers.ts");
  const seen: { senderName: string | null; receiverNames: string[] }[] = [];
  const report = (transRef: string | null): PrecheckReport => ({
    qr: transRef ? "ok" : "missing", trans_ref: transRef, sending_bank: "กสิกรไทย", ocr: "ok",
    amount: "found", amounts_read: [150000], receiver: "found", sender: "found", checked_at: new Date().toISOString(),
  });
  let next = report("TXN-0001");
  const { gw, cleanup } = await makeGateway({ slipPrecheck: async (_img, _mime, expect) => { seen.push(expect); return next; } }, { slipPrecheck: true });
  try {
    const m = await createMerchant(gw);
    const auth = { authorization: `Bearer ${m.live_secret_key}` };
    const pay = async () => (await gw.app.inject({ method: "POST", url: "/v1/payments", headers: auth,
      payload: { amount: 150000, method: "promptpay", customer_name: "ธนิตศักดิ์ ก่อภพโพธิพงศ์" } })).json();
    const upload = (id: string) => {
      const boundary = "----b";
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="slip"; filename="s.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
        slip, Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      return gw.app.inject({ method: "POST", url: `/checkout/${id}/slip`, headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, payload: body });
    };

    const a = await pay();
    assert.equal(a.customer_name, "ธนิตศักดิ์ ก่อภพโพธิพงศ์");
    const up = await upload(a.id);
    assert.ok(up.statusCode < 300, up.body);
    assert.equal(seen[0]!.senderName, "ธนิตศักดิ์ ก่อภพโพธิพงศ์");
    const owner = await webLogin(gw, "dashboard", { secret_key: m.live_secret_key });
    const got = (await owner("GET", `/payments/${a.id}`)).json();
    assert.equal(got.status, "awaiting_review", "a person still decides");
    assert.equal(got.slip_verification.reason, "precheck_passed");
    assert.equal(got.slip_precheck.trans_ref, "TXN-0001");
    assert.equal(got.slip_precheck.sending_bank, "กสิกรไทย");

    // The same slip for a second payment is refused straight away.
    const b = await pay();
    await upload(b.id);
    const gotB = (await owner("GET", `/payments/${b.id}`)).json();
    assert.equal(gotB.status, "pending");
    assert.equal(gotB.slip_verification.reason, "duplicate_slip");

    // A slip with no readable QR is flagged for a closer look.
    next = report(null);
    const c = await pay();
    await upload(c.id);
    assert.equal((await owner("GET", `/payments/${c.id}`)).json().slip_verification.reason, "precheck_attention");

    // Approving the first claims its transfer.
    assert.equal((await owner("POST", `/payments/${a.id}/approve`, {})).statusCode, 200);
    assert.equal((gw.db.prepare("SELECT payment_id FROM used_slips WHERE trans_ref = 'TXN-0001'").get() as { payment_id: string }).payment_id, a.id);
  } finally {
    await cleanup();
  }
});
