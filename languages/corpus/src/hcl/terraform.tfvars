region         = "eu-central-1"
instance_count = 3
enable_logging = false

subnets = {
  a = {
    cidr   = "10.0.1.0/24"
    az     = "eu-central-1a"
    public = true
  }
  b = {
    cidr = "10.0.2.0/24"
    az   = "eu-central-1b"
  }
}

allowed_cidrs = [
  "192.168.0.0/16",
  "172.16.0.0/12",
]
