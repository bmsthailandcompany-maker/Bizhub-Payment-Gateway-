<?php
/**
 * Plugin Name: BIZHUB PAY for WooCommerce
 * Description: รับชำระเงินผ่าน BIZHUB PAY (PromptPay, บัตร, โอนเงิน) เงินเข้าบัญชีร้านโดยตรง
 * Version: 1.0.0
 * Author: BIZHUB PAY
 * Requires at least: 6.0
 * Requires PHP: 7.4
 * WC requires at least: 7.0
 * License: GPL-2.0-or-later
 * Text Domain: bizhubpay
 */

if (!defined('ABSPATH')) {
    exit;
}

add_action('before_woocommerce_init', function () {
    if (class_exists(\Automattic\WooCommerce\Utilities\FeaturesUtil::class)) {
        \Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility('custom_order_tables', __FILE__, true);
    }
});

add_action('plugins_loaded', function () {
    if (!class_exists('WC_Payment_Gateway')) {
        return;
    }
    require_once __DIR__ . '/includes/class-wc-gateway-bizhubpay.php';
    add_filter('woocommerce_payment_gateways', function ($gateways) {
        $gateways[] = 'WC_Gateway_BizhubPay';
        return $gateways;
    });
});

// Webhook endpoint: https://your-shop/?wc-api=bizhubpay
add_action('woocommerce_api_bizhubpay', function () {
    $gateways = WC()->payment_gateways()->payment_gateways();
    if (isset($gateways['bizhubpay'])) {
        $gateways['bizhubpay']->handle_webhook();
    }
    status_header(404);
    exit;
});
