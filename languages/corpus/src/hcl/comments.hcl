# Hash comment.
// Slash comment.
/*
  Block comment
  spanning lines.
*/
listener "tcp" {
  address     = "0.0.0.0:8200" # trailing hash
  tls_disable = 1              // trailing slash
}

storage "raft" {
  path    = "/opt/vault/data"
  node_id = "node_1"
}

ui            = true
api_addr      = "https://vault.example.com:8200"
disable_mlock = true
