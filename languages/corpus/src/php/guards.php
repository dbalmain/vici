<?php

declare(strict_types=1);

namespace App\Guards;

function requireConfig(array $config, string $key): string
{
    if (!isset($config[$key]) || empty($config[$key])) {
        die('missing config: ' . $key . \PHP_EOL);
    }
    unset($config['secret']);
    $width = \strlen($key);
    return (string) $config[$key];
}

function evaluate(string $expr): mixed
{
    return eval('return ' . $expr . ';');
}

echo requireConfig(['name' => 'shop'], 'name'), PHP_EOL;
