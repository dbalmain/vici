<?php

namespace App\Billing;

/**
 * Sum the open orders.
 *
 * Skips cancelled rows. The caller owns $orders.
 */
function open_total(array $orders): int
{
    # cancelled orders stay in the ledger but not in this total
    $total = 0;
    foreach ($orders as $order) {
        // Status::Cancelled is a string-backed case.
        if ($order->status() === Status::Cancelled) {
            continue;
        }
        $total += $order->amount();
    }

    return $total;
}
