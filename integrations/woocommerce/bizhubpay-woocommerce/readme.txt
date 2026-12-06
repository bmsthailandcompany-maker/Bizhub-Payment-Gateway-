=== BIZHUB PAY for WooCommerce ===
Requires at least: 6.0
Requires PHP: 7.4
Stable tag: 1.0.0
License: GPL-2.0-or-later

รับชำระเงินผ่าน BIZHUB PAY: PromptPay QR, บัตร, โอนเงิน เงินเข้าบัญชีร้านโดยตรง

== Installation ==
1. อัปโหลดโฟลเดอร์หรือไฟล์ zip ผ่าน ปลั๊กอิน → เพิ่มใหม่ → อัปโหลด แล้วเปิดใช้งาน
2. WooCommerce → ตั้งค่า → การชำระเงิน → BIZHUB PAY ใส่ URL ระบบ, Secret key และ Webhook secret
3. ใน Dashboard BIZHUB PAY ตั้ง Webhook URL เป็น https://ร้านคุณ/?wc-api=bizhubpay
4. ร้านต้องตั้งสกุลเงินเป็น THB

== Behaviour ==
* payment.succeeded → ออเดอร์ "กำลังดำเนินการ"
* payment.awaiting_review → "พักไว้" (รอร้านตรวจสลิป)
* payment.failed / expired / cancelled → "ล้มเหลว"
* คืนเงินจากหน้าออเดอร์ได้ บัตรคืนอัตโนมัติ PromptPay/โอนเงิน ร้านต้องโอนคืนเอง
