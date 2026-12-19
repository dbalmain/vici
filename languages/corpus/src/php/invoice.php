<?php

namespace App\Billing;

class Invoice extends Order implements Payable
{
    use Timestamps;

    public static int $issued = 0;

    public function __construct(
        private readonly Order $order,
        private readonly string $number,
    ) {
        self::$issued++;
    }

    public function amount(): int
    {
        return parent::amount() + $this->order->cents();
    }

    public static function nextNumber(): string
    {
        return 'INV-' . self::$issued;
    }
}
