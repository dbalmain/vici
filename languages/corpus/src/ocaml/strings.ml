let plain = "tab\there, newline\n, quote \" and backslash \\"
let numeric = "\065\x42\o103 and \u{1F600}"
let continued = "first line \
                 continued"
let chars = [ 'a'; '\n'; '\''; '\\'; '\065'; '\x41'; '\o101'; ' ' ]
let quoted = {|raw "text" with \n no escapes|}
let tagged = {sql|SELECT * FROM t WHERE name = 'x' | 1|sql}
let nested_bar = {html|<p>a | b</p>|html}
let empty_quoted = {||}
let extension = {%sql| SELECT 1 |}
let ext_tagged = {%html t|<b>bold</b>|t}
let utf8 = "naïve café — ünïcödé"
let accented = {é|accented id|é}
let fmt = Printf.sprintf "%s=%d" "k" 1
let percent = "100% done"
