<?php

namespace App\Util;

class Probe
{
    public static $bar = 1;
    private string $prop = 'name';

    public function run(string $key, $a = Probe::$bar): int
    {
        try {
            return namespace\strlen($key);
        } catch (\Exception $e) {
            echo $this->prop;
            echo $this->$prop;
            echo $this->{$this->prop};
            echo Probe::$bar;
            return $e->getCode();
        }
    }
}
