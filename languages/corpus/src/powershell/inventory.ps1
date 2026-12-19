enum Shade {
    Red
    Blue = 2
    Green = 3
}

class Widget : Item {
    hidden static [int]$NextId = 1
    [string]$Name
    [Shade]$Color

    [int] Scale([int]$factor) {
        return $this.Name.Length * $factor
    }

    [string] Describe() {
        return "$($this.Name) $($this.Color)"
    }
}
