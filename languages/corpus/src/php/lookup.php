<?php

namespace App\Billing;

function read_column(object $row, string $field): mixed|null
{
    $value = $$field;
    $also = ${'field'};
    $method = 'amount';

    return $row->$method();
}
