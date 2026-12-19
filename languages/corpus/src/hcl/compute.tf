data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"]

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd/ubuntu-jammy-22.04-amd64-server-*"]
  }
}

resource "aws_instance" "web" {
  count         = var.instance_count
  ami           = data.aws_ami.ubuntu.id
  instance_type = count.index == 0 ? "t3.medium" : "t3.small"
  subnet_id     = values(aws_subnet.this)[count.index % length(aws_subnet.this)].id

  user_data = <<-EOT
    #!/bin/bash
    echo "hello from ${count.index}" > /var/www/index.html
    systemctl enable --now nginx
  EOT

  lifecycle {
    create_before_destroy = true
    ignore_changes        = [tags["LastDeployed"]]
  }

  depends_on = [aws_vpc.main]
}
