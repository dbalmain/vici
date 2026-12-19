a = "esc \" \n \r \t \\ \u00e9 \U0001F600 end"
d = "$${not} %%{not} $x %x $ %"
e = "${"nested ${"deep"}"}"
f = <<EOT
  EOTX is not the end
EOT trailing words
  EOT  
EOT
g = <<-E-1_x
body ${1} %{if true}y%{endif}
  E-1_x
i = <<ÉTÉ
ÉTÉ
still inside
EOT

