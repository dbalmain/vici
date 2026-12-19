variable "region" {
  description = "AWS region to deploy into"
  type        = string
  default     = "eu-west-1"
}

variable "instance_count" {
  type    = number
  default = 2

  validation {
    condition     = var.instance_count > 0 && var.instance_count <= 10
    error_message = "The instance count must be between 1 and 10."
  }
}

variable "subnets" {
  type = map(object({
    cidr = string
    az   = string
    public = optional(bool, false)
  }))
}

variable "enable_logging" {
  type      = bool
  default   = true
  sensitive = false
  nullable  = false
}
