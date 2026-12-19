<?php

namespace App\Http;

use App\Billing\Order;

#[Route('/orders/{id}', methods: ['GET'])]
function show(string $id): Order
{
    try {
        return Order::find(id: $id);
    } catch (LookupError $error) {
        throw new \RuntimeException($error->getMessage(), previous: $error);
    }
}
