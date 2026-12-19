enum =:=[A, B]:
  case Refl[A]() extends (A =:= A)
enum +:[A] extends Base
enum ~>[A] derives Eq
enum <+> {
  case X
}
val r = enum + 1
val s = enum = 2
enum ::/[A]
