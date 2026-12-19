locals {
  common_tags = {
    Project     = "acme"
    Environment = terraform.workspace
    ManagedBy   = "terraform"
  }
  public_subnets = { for name, s in var.subnets : name => s if s.public }
  az_names       = [for s in values(var.subnets) : s.az]
}

resource "aws_vpc" "main" {
  cidr_block           = "10.0.0.0/16"
  enable_dns_hostnames = true

  tags = merge(local.common_tags, {
    Name = "${local.common_tags.Project}-vpc"
  })
}

resource "aws_subnet" "this" {
  for_each = var.subnets

  vpc_id                  = aws_vpc.main.id
  cidr_block              = each.value.cidr
  availability_zone       = each.value.az
  map_public_ip_on_launch = each.value.public

  tags = {
    Name = "subnet-${each.key}"
  }
}
