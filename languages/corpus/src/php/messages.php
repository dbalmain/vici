<?php

namespace App\Billing;

function describe(Order $order, int $cents): string
{
    $simple = "cost $cents";
    $member = "id $order->id";
    $complex = "order {$order->id} for {$order->buyer()?->name()}";
    $escaped = "line\n\t\$cents";
    $single = 'no $interpolation and no \n';
    $query = <<<SQL
        select id, total
        from orders
        where id = {$order->id}
        SQL;
    $raw = <<<'TEXT'
        $cents is not expanded
        TEXT;

    return $simple . $member . $complex . $escaped . $single . $query . $raw;
}
