<?php

namespace App\Billing;

function price(int|string $sku, bool $taxed = true): float
{
    $base = match (true) {
        $sku === 0, $sku === '0' => 0.0,
        is_string($sku) => (float) hexdec($sku),
        default => (float) $sku,
    };
    $flag = $taxed !== false;
    $ratio = 1.5e-2;
    $mask = 0xFF & 0b1010;
    $bare = $sku instanceof Box;
    $ok = $sku instanceof \App\Billing\Order;
    if (!$ok && $base > 0 || $flag) {
        $base += 100;
    }

    return $taxed ? $base * $ratio : $base;
}
