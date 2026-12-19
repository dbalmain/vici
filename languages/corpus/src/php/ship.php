<?php

namespace App\Billing;

function ship(Order $order, Status $status, string &...$notes): Status
{
    $label = fn (Order $row): string => $row->label();
    $log = function (string $line) use ($order, &$notes): void {
        $notes[] = $order->id() . ': ' . $line;
    };
    $format = strlen(...);
    $double = static fn (int $n): int => $n * 2;

    $buyer = $order->buyer()?->name(format: 'short');
    $built = new Order(id: $order->id(), cents: $order->amount());

    $next = match ($status) {
        Status::Pending, Status::Shipped => $log('go'),
        default => $log('stop'),
    };

    return $status;
}
