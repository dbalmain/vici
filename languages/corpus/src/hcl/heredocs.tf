locals {
  plain = <<EOT
line one
  indented ${var.region}
EOT

  stripped = <<-POLICY
    {
      "Version": "2012-10-17",
      "Statement": [{ "Effect": "Allow", "Action": "s3:*" }]
    }
  POLICY

  directive = <<EOF2
%{ if var.enable_logging }
logging = on
%{ endif }
EOF2

  json = jsonencode({
    name = "acme"
    tags = ["a", "b"]
  })
}
