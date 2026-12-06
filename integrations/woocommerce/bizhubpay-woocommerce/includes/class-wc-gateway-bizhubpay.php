<?php
if (!defined('ABSPATH')) {
    exit;
}

class WC_Gateway_BizhubPay extends WC_Payment_Gateway
{
    const META_PAYMENT_ID = '_bizhubpay_payment_id';

    public function __construct()
    {
        $this->id = 'bizhubpay';
        $this->method_title = 'BIZHUB PAY';
        $this->method_description = 'รับชำระเงิน PromptPay บัตร หรือโอนเงิน ผ่าน BIZHUB PAY เงินเข้าบัญชีร้านโดยตรง';
        $this->has_fields = false;
        $this->supports = array('products', 'refunds');

        $this->init_form_fields();
        $this->init_settings();

        $this->title = $this->get_option('title');
        $this->description = $this->get_option('description');
        $this->enabled = $this->get_option('enabled');

        add_action('woocommerce_update_options_payment_gateways_' . $this->id, array($this, 'process_admin_options'));
    }

    public function init_form_fields()
    {
        $this->form_fields = array(
            'enabled' => array('title' => 'เปิดใช้งาน', 'type' => 'checkbox', 'label' => 'รับชำระเงินด้วย BIZHUB PAY', 'default' => 'no'),
            'title' => array('title' => 'ชื่อที่ลูกค้าเห็น', 'type' => 'text', 'default' => 'พร้อมเพย์ / โอนเงิน / บัตร (BIZHUB PAY)'),
            'description' => array('title' => 'คำอธิบาย', 'type' => 'textarea', 'default' => 'สแกน QR พร้อมเพย์ด้วยแอปธนาคารใดก็ได้ หรือชำระด้วยบัตร'),
            'base_url' => array('title' => 'URL ระบบ BIZHUB PAY', 'type' => 'text', 'description' => 'เช่น https://pay.bizhubpay.com', 'default' => ''),
            'secret_key' => array('title' => 'Secret key', 'type' => 'password', 'description' => 'sk_test_… สำหรับทดสอบ หรือ sk_live_… สำหรับรับเงินจริง'),
            'webhook_secret' => array('title' => 'Webhook secret', 'type' => 'password', 'description' => 'ดูได้ใน Dashboard BIZHUB PAY ตั้ง Webhook URL เป็น ' . esc_html(add_query_arg('wc-api', 'bizhubpay', home_url('/')))),
            'method' => array(
                'title' => 'วิธีชำระเงิน',
                'type' => 'select',
                'default' => 'promptpay',
                'options' => array('promptpay' => 'PromptPay QR', 'card' => 'บัตรเครดิต/เดบิต', 'bank_transfer' => 'โอนเงินเข้าบัญชี'),
            ),
        );
    }

    public function is_available()
    {
        if (get_woocommerce_currency() !== 'THB' || !$this->get_option('base_url') || !$this->get_option('secret_key')) {
            return false;
        }
        return parent::is_available();
    }

    private function api($method, $path, $body = null, $idempotency_key = null)
    {
        $headers = array(
            'Authorization' => 'Bearer ' . $this->get_option('secret_key'),
            'Content-Type' => 'application/json',
        );
        if ($idempotency_key) {
            $headers['Idempotency-Key'] = $idempotency_key;
        }
        $args = array('method' => $method, 'timeout' => 30, 'headers' => $headers);
        if ($body !== null) {
            $args['body'] = wp_json_encode($body);
        }
        $res = wp_remote_request(untrailingslashit($this->get_option('base_url')) . $path, $args);
        if (is_wp_error($res)) {
            return $res;
        }
        $code = wp_remote_retrieve_response_code($res);
        $json = json_decode(wp_remote_retrieve_body($res), true);
        if ($code >= 300) {
            $msg = isset($json['error']['message']) ? $json['error']['message'] : 'HTTP ' . $code;
            return new WP_Error('bizhubpay_api', $msg);
        }
        return $json;
    }

    public function process_payment($order_id)
    {
        $order = wc_get_order($order_id);
        $name = trim($order->get_billing_first_name() . ' ' . $order->get_billing_last_name());
        $body = array(
            'amount' => (int) round($order->get_total() * 100),
            'method' => $this->get_option('method', 'promptpay'),
            'reference' => (string) $order->get_order_number(),
            'description' => mb_substr(get_bloginfo('name') . ' #' . $order->get_order_number(), 0, 255),
            'return_url' => $this->get_return_url($order),
            'metadata' => array('wc_order_id' => (string) $order->get_id()),
        );
        if ($name !== '') {
            $body['customer_name'] = mb_substr($name, 0, 120);
        }
        // One payment per order attempt; the key makes a retried request return the same payment.
        $attempt = (int) $order->get_meta('_bizhubpay_attempt') + 1;
        $payment = $this->api('POST', '/v1/payments', $body, 'wc-' . $order->get_id() . '-' . $attempt . '-' . $order->get_order_key());
        if (is_wp_error($payment)) {
            wc_add_notice('สร้างรายการชำระเงินไม่สำเร็จ: ' . $payment->get_error_message(), 'error');
            return array('result' => 'failure');
        }
        $order->update_meta_data('_bizhubpay_attempt', $attempt);
        $order->update_meta_data(self::META_PAYMENT_ID, $payment['id']);
        $order->update_status('pending', 'รอชำระเงิน BIZHUB PAY ' . $payment['id']);
        $order->save();
        return array('result' => 'success', 'redirect' => $payment['checkout_url']);
    }

    public function process_refund($order_id, $amount = null, $reason = '')
    {
        $order = wc_get_order($order_id);
        $payment_id = $order->get_meta(self::META_PAYMENT_ID);
        if (!$payment_id) {
            return new WP_Error('bizhubpay_refund', 'ไม่พบรายการชำระเงินของออเดอร์นี้');
        }
        $body = array('reason' => mb_substr($reason ?: 'WooCommerce refund', 0, 255));
        if ($amount !== null) {
            $body['amount'] = (int) round($amount * 100);
        }
        $refund = $this->api('POST', '/v1/payments/' . rawurlencode($payment_id) . '/refunds', $body);
        if (is_wp_error($refund)) {
            return $refund;
        }
        $note = $refund['kind'] === 'manual'
            ? 'บันทึกคืนเงินใน BIZHUB PAY แล้ว กรุณาโอนเงินคืนลูกค้าจากบัญชีร้าน'
            : 'คืนเงินเข้าบัตรลูกค้าแล้ว';
        $order->add_order_note($note . ' (' . $refund['id'] . ')');
        return true;
    }

    private function verify_signature($body, $header)
    {
        $secret = $this->get_option('webhook_secret');
        if (!$secret || !$header) {
            return false;
        }
        $parts = array();
        foreach (explode(',', $header) as $kv) {
            $p = explode('=', trim($kv), 2);
            if (count($p) === 2) {
                $parts[$p[0]] = $p[1];
            }
        }
        if (empty($parts['t']) || empty($parts['v1']) || abs(time() - (int) $parts['t']) > 300) {
            return false;
        }
        return hash_equals(hash_hmac('sha256', $parts['t'] . '.' . $body, $secret), $parts['v1']);
    }

    public function handle_webhook()
    {
        $body = file_get_contents('php://input');
        $sig = isset($_SERVER['HTTP_BIZHUB_SIGNATURE']) ? wp_unslash($_SERVER['HTTP_BIZHUB_SIGNATURE']) : '';
        if (!$this->verify_signature($body, $sig)) {
            status_header(400);
            exit;
        }
        $event = json_decode($body, true);
        $payment = isset($event['data']) ? $event['data'] : array();
        $order_id = isset($payment['metadata']['wc_order_id']) ? absint($payment['metadata']['wc_order_id']) : 0;
        $order = $order_id ? wc_get_order($order_id) : false;
        // Only act on the payment this order is currently waiting for.
        if (!$order || $order->get_meta(self::META_PAYMENT_ID) !== ($payment['id'] ?? '')) {
            status_header(200);
            exit;
        }
        switch ($event['type'] ?? '') {
            case 'payment.succeeded':
                if (!$order->is_paid()) {
                    $order->payment_complete($payment['id']);
                    $order->add_order_note('ได้รับเงินแล้ว (BIZHUB PAY)');
                }
                break;
            case 'payment.awaiting_review':
                $order->update_status('on-hold', 'ลูกค้าแนบสลิปแล้ว รอตรวจใน BIZHUB PAY');
                break;
            case 'payment.failed':
            case 'payment.expired':
            case 'payment.cancelled':
                if (!$order->is_paid()) {
                    $order->update_status('failed', 'BIZHUB PAY: ' . substr($event['type'], 8));
                }
                break;
        }
        status_header(200);
        exit;
    }
}
