<?php

namespace App\Billing;

trait Timestamps
{
    public ?string $createdAt = null;

    public ?string $updatedAt = null;

    public function touch(): void
    {
        $this->updatedAt = gmdate(DATE_ATOM);
    }
}
