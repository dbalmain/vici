<?php

declare(strict_types=1);

namespace App\Billing;

use App\Auth\User;
use function App\Support\money;
use const App\Config\TAX_RATE;

/**
 * An order a customer has already paid for.
 */
#[Audited('billing')]
readonly class Order implements Payable
{
    public const int MAX_LINES = 50;

    public function __construct(
        public private(set) string $id,
        protected readonly int $cents,
        private ?User $buyer = null,
    ) {}

    public function label(): string
    {
        return "order {$this->id}";
    }

    public function tax(): int
    {
        return (int) round($this->cents * self::MAX_LINES);
    }
}
