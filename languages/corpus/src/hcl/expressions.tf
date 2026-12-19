locals {
  numbers   = [1, 2.5, 1.5e3, -4]
  joined    = join(",", [for n in local.numbers : tostring(n)])
  nested    = { a = { b = [true, false, null] } }
  lookup    = lookup(local.nested.a, "b", [])
  splat     = local.items[*].name
  legacy    = local.items.*.name
  ternary   = length(local.numbers) > 3 ? "many" : "few"
  math      = (1 + 2) * 3 / 4 % 5 - 6
  logic     = !true || (false && true)
  compare   = 1 != 2 && 3 >= 2 && 4 <= 5 && 6 < 7
  escapes   = "tab\there \"quoted\" é and $${literal} and %%{literal}"
  templated = "prefix-%{ if var.enable_logging }on%{ else }off%{ endif }"
  expanded  = concat(local.numbers...)
  try_value = try(local.nested.a.c, "default")
  object    = {
    "quoted key" = 1
    (local.joined) = 2
  }
}
