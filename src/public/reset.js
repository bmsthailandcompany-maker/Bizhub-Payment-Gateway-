/* /reset-password?token=…: choose a new password from an emailed reset or invitation link. */
(() => {
  "use strict";
  const { h } = UI;
  const root = document.getElementById("app");
  const token = new URLSearchParams(location.search).get("token") || "";
  history.replaceState(null, "", location.pathname); // keep the token out of the address bar and history
  const shell = (...kids) => root.replaceChildren(h("div", { class: "login-scene" }, h("div", { class: "login-shell" },
    h("div", { class: "login-brand", role: "img", "aria-label": "BIZHUB PAY" }), h("div", { class: "card login unified-login" }, ...kids))));
  const done = (scope) => shell(
    h("h1", {}, "ตั้งรหัสผ่านเรียบร้อย ✓"),
    h("p", { class: "login-subtitle" }, "เข้าสู่ระบบด้วยอีเมลและรหัสผ่านใหม่ได้เลย อุปกรณ์อื่นที่เคยเข้าสู่ระบบไว้ถูกออกจากระบบแล้ว"),
    h("a", { class: "btn primary login-submit", href: "/dashboard" }, "เข้าสู่ระบบ"));
  if (!token) return shell(h("h1", {}, "ลิงก์ไม่ครบ"), h("p", { class: "error" }, "กรุณาเปิดลิงก์จากอีเมลอีกครั้ง หรือขอลิงก์ใหม่ที่หน้าเข้าสู่ระบบ"), h("a", { class: "btn", href: "/dashboard" }, "ไปหน้าเข้าสู่ระบบ"));
  const err = h("p", { class: "error", role: "alert" });
  const pw = h("input", { type: "password", autocomplete: "new-password", required: true, minlength: 8 });
  const again = h("input", { type: "password", autocomplete: "new-password", required: true });
  const btn = h("button", { class: "btn primary login-submit", type: "submit" }, "บันทึกรหัสผ่านใหม่");
  shell(h("form", { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = "";
    if (pw.value !== again.value) { err.textContent = "รหัสผ่านทั้งสองช่องไม่ตรงกัน"; return; }
    btn.disabled = true;
    try {
      const r = await fetch("/account/api/reset", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "bizhub-web" }, body: JSON.stringify({ token, password: pw.value }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error?.message || "บันทึกไม่สำเร็จ");
      done(j.scope);
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  } },
    h("h1", {}, "ตั้งรหัสผ่านใหม่"),
    h("label", { class: "f" }, "รหัสผ่านใหม่", pw, h("span", { class: "small muted" }, "อย่างน้อย 8 ตัวอักษร มีทั้งตัวอักษรและตัวเลข")),
    h("label", { class: "f" }, "ยืนยันรหัสผ่านใหม่", again),
    err, btn));
  pw.focus();
})();
