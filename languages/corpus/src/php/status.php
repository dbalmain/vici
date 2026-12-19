<?php

namespace App\Billing;

enum Status: string implements \JsonSerializable
{
    case Pending = 'pending';
    case Shipped = 'shipped';
    case Cancelled = 'cancelled';

    public function isOpen(): bool
    {
        return $this === self::Pending;
    }
}
