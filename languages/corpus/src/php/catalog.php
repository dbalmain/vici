<?php

namespace App\Billing;

function totals(array $lines): int
{
    $sum = 0;
    foreach ($lines as $sku => $line) {
        if (!is_array($line)) {
            continue;
        }
        $sum += (int) ($line['cents'] ?? 0);
    }
    [$first, $second] = $lines;

    return $sum;
}
