module Physics

[<Measure>]
type m

[<Measure>]
type s

[<Measure>]
type kg

let gravity = 9.81<m / s ^ 2>

let fallDistance (t: float<s>) : float<m> = 0.5 * gravity * t * t

let force (mass: float<kg>) = mass * gravity

let speeds = [ 1.0<m/s>; 2.5<m/s> ]
let hex, bin, oct, big = 0xFF, 0b1010, 0o17, 9_000_000_000L
let small, ch, unsignedByte = 1.5e-3, 'x', 255uy
