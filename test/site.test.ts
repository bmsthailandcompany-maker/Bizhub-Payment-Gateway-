import assert from "node:assert/strict";
import zlib from "node:zlib";
import { test } from "node:test";
import { createMerchant, makeGateway } from "./helpers.ts";
import { buildZip } from "../src/routes/downloads.ts";

test("landing page, API docs and integration downloads are public", async () => {
  const { gw, cleanup } = await makeGateway();
  try {
    const home = await gw.app.inject({ method: "GET", url: "/" });
    assert.equal(home.statusCode, 200);
    assert.match(home.headers["content-type"] as string, /text\/html/);
    assert.match(home.body, /BIZHUB/);
    assert.match(home.body, /href="\/docs"/);
    assert.match(home.body, /href="\/terms"/);
    assert.match(home.body, /href="\/status"/);
    assert.match(String(home.headers["content-security-policy"]), /script-src 'self'/);
    assert.doesNotMatch(home.body, /<script(?![^>]*src=)/, "no inline scripts");

    const docs = await gw.app.inject({ method: "GET", url: "/docs" });
    assert.equal(docs.statusCode, 200);
    for (const s of ["/v1/payments", "Bizhub-Signature", "Idempotency-Key", "/refunds", "starting_after", "payment.succeeded", "bizhubpay.js", "WooCommerce"]) {
      assert.ok(docs.body.includes(s), `docs mention ${s}`);
    }
    assert.doesNotMatch(docs.body, /<script>/, "code samples are escaped");

    const js = await gw.app.inject({ method: "GET", url: "/js/bizhubpay.js" });
    assert.equal(js.statusCode, 200);
    assert.equal(js.headers["access-control-allow-origin"], "*");
    assert.match(js.body, /window\.BizhubPay/);

    const zip = await gw.app.inject({ method: "GET", url: "/downloads/bizhubpay-woocommerce.zip" });
    assert.equal(zip.statusCode, 200);
    assert.equal(zip.headers["content-type"], "application/zip");
    const buf = zip.rawPayload;
    assert.equal(buf.readUInt32LE(0), 0x04034b50);
    assert.ok(buf.includes(Buffer.from("bizhubpay-woocommerce/bizhubpay-woocommerce.php")));
    assert.ok(buf.includes(Buffer.from("bizhubpay-woocommerce/includes/class-wc-gateway-bizhubpay.php")));
  } finally {
    await cleanup();
  }
});

test("the dashboard is still reachable and checkout status can be read cross-origin by the button", async () => {
  const { gw, cleanup } = await makeGateway();
  try {
    const dash = await gw.app.inject({ method: "GET", url: "/dashboard" });
    assert.ok([200, 302].includes(dash.statusCode));
    const m = await createMerchant(gw);
    const created = await gw.app.inject({
      method: "POST", url: "/v1/payments", headers: { authorization: `Bearer ${m.test_secret_key}` },
      payload: { amount: 10000, method: "promptpay" },
    });
    assert.equal(created.statusCode, 201, created.body);
    const st = await gw.app.inject({ method: "GET", url: `/checkout/${created.json().id}/status` });
    assert.equal(st.headers["access-control-allow-origin"], "*");
    assert.deepEqual(Object.keys(st.json()).sort(), ["id", "status"]);
  } finally {
    await cleanup();
  }
});

test("zip builder output round-trips", () => {
  const files = [{ name: "a/hello.txt", data: Buffer.from("สวัสดี".repeat(50)) }, { name: "a/b/x.php", data: Buffer.from("<?php echo 1;") }];
  const zip = buildZip(files);
  let off = 0;
  for (const f of files) {
    assert.equal(zip.readUInt32LE(off), 0x04034b50);
    const csize = zip.readUInt32LE(off + 18);
    const nlen = zip.readUInt16LE(off + 26);
    assert.equal(zip.subarray(off + 30, off + 30 + nlen).toString(), f.name);
    const data = zlib.inflateRawSync(zip.subarray(off + 30 + nlen, off + 30 + nlen + csize));
    assert.deepEqual(data, f.data);
    assert.equal(zip.readUInt32LE(off + 14), zlib.crc32(f.data) >>> 0);
    off += 30 + nlen + csize;
  }
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
});
