output "vpc_id" {
  description = "The ID of the VPC"
  value       = aws_vpc.main.id
}

output "instance_ips" {
  value     = aws_instance.web[*].private_ip
  sensitive = true
}

output "subnet_ids" {
  value = { for k, s in aws_subnet.this : k => s.id }
}

output "summary" {
  value = <<EOT
VPC:      ${aws_vpc.main.id}
Subnets:  ${length(aws_subnet.this)}
%{ for ip in aws_instance.web[*].private_ip ~}
  - ${ip}
%{ endfor ~}
EOT
}
