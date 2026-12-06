/*! BIZHUB PAY payment button. Usage:
 *  <div data-bizhubpay-checkout="https://<host>/checkout/pay_..." data-label="ชำระเงิน"></div>
 *  <script src="https://<host>/js/bizhubpay.js" async></script>
 * Fires DOM events on document: bizhubpay:<status> and bizhubpay:closed, detail = { id, status }.
 * These are a convenience for the page only; confirm payment on your server (webhook) before fulfilling. */
(function () {
  "use strict";
  if (window.BizhubPay) return;
  var FINAL = { succeeded: 1, failed: 1, expired: 1, cancelled: 1 };
  var STYLE_ID = "bizhubpay-style";

  function css() {
    if (document.getElementById(STYLE_ID)) return;
    var s = document.createElement("style");
    s.id = STYLE_ID;
    s.textContent =
      ".bizhubpay-btn{display:inline-flex;align-items:center;gap:10px;padding:12px 22px;border:0;border-radius:12px;cursor:pointer;" +
      "font:700 16px/1.2 system-ui,'Noto Sans Thai',sans-serif;color:#fff;background:linear-gradient(100deg,#0996ee,#0747ae);box-shadow:0 6px 18px rgba(7,93,204,.3)}" +
      ".bizhubpay-btn:hover{filter:brightness(1.08)}.bizhubpay-btn[disabled]{opacity:.65;cursor:wait}" +
      ".bizhubpay-btn .bz-mark{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:6px;background:#fff;color:#0747ae;font-size:13px;font-weight:900}";
    (document.head || document.documentElement).appendChild(s);
  }

  function parse(url) {
    var a = document.createElement("a");
    a.href = url;
    var m = /\/checkout\/([A-Za-z0-9_]+)\/?$/.exec(a.pathname);
    if (!/^https?:$/.test(a.protocol) || !m) throw new Error("BizhubPay: invalid checkout URL " + url);
    return { origin: a.protocol + "//" + a.host, id: m[1], url: a.protocol + "//" + a.host + "/checkout/" + m[1] };
  }

  function emit(name, detail, el) {
    var ev;
    try { ev = new CustomEvent("bizhubpay:" + name, { detail: detail, bubbles: true }); }
    catch (_) { ev = document.createEvent("CustomEvent"); ev.initCustomEvent("bizhubpay:" + name, true, false, detail); }
    (el || document).dispatchEvent(ev);
  }

  function status(c) {
    return fetch(c.origin + "/checkout/" + c.id + "/status", { cache: "no-store", credentials: "omit" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
  }

  function open(url, el) {
    var c = parse(url);
    var w = 440, h = 760;
    var left = Math.max(0, (window.screenX || 0) + ((window.outerWidth || w) - w) / 2);
    var top = Math.max(0, (window.screenY || 0) + ((window.outerHeight || h) - h) / 2);
    var win = window.open(c.url, "bizhubpay_" + c.id, "width=" + w + ",height=" + h + ",left=" + left + ",top=" + top);
    if (!win) { window.location.href = c.url; return; }
    var last = null, done = false;
    var timer = setInterval(function () {
      if (done) return;
      var closed = win.closed;
      status(c).then(function (s) {
        if (done) return;
        if (s && s.status !== last) {
          last = s.status;
          if (s.status !== "pending") emit(s.status, { id: c.id, status: s.status }, el);
        }
        if ((s && FINAL[s.status]) || closed) {
          done = true;
          clearInterval(timer);
          if (closed && !(s && FINAL[s.status])) emit("closed", { id: c.id, status: s ? s.status : null }, el);
          if (s && FINAL[s.status] && !win.closed) try { win.close(); } catch (_) {}
        }
      });
    }, 3000);
    return win;
  }

  function mount(el) {
    if (el.getAttribute("data-bizhubpay-ready")) return;
    var url = el.getAttribute("data-bizhubpay-checkout");
    try { parse(url); } catch (e) { console.error(e.message); return; }
    el.setAttribute("data-bizhubpay-ready", "1");
    css();
    var b = document.createElement("button");
    b.type = "button";
    b.className = "bizhubpay-btn";
    var mark = document.createElement("span");
    mark.className = "bz-mark";
    mark.textContent = "B";
    b.appendChild(mark);
    b.appendChild(document.createTextNode(el.getAttribute("data-label") || "ชำระเงินด้วย BIZHUB PAY"));
    b.addEventListener("click", function () { open(url, el); });
    el.appendChild(b);
  }

  function scan() {
    var list = document.querySelectorAll("[data-bizhubpay-checkout]");
    for (var i = 0; i < list.length; i++) mount(list[i]);
  }

  window.BizhubPay = { open: function (url) { return open(url); }, mount: mount, scan: scan };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", scan);
  else scan();
})();
