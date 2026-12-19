<?php

namespace App\Billing;

interface Payable
{
    public function amount(): int;

    public function label(): string;
}
