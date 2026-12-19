// A label token and the expression it marks are different nodes.

fun f() {
    label@ value
    val x = label@ value
}
