module "database" {
  source  = "terraform-aws-modules/rds/aws"
  version = "6.5.0"

  identifier = "acme-${terraform.workspace}"
  engine     = "postgres"
  multi_az   = terraform.workspace == "prod"

  providers = {
    aws = aws.replica
  }
}

moved {
  from = aws_instance.old
  to   = aws_instance.web[0]
}

import {
  to = aws_s3_bucket.logs
  id = "acme-logs"
}

check "health" {
  data "http" "site" {
    url = "https://${aws_instance.web[0].public_dns}/health"
  }

  assert {
    condition     = data.http.site.status_code == 200
    error_message = "The site returned ${data.http.site.status_code}."
  }
}
