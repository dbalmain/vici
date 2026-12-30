# Summarise a list of orders by customer.
#   jq -f orders.jq orders.json

def round2: . * 100 | round / 100;

# Lines without a price count as free.
def line_total: (.price // 0) * (.quantity // 1);

def total(lines; $tax):
  reduce lines as $line (0; . + ($line | line_total)) * (1 + $tax);

.orders
| map(select(.status != "cancelled" and (.lines | length) > 0))
| group_by(.customer.id)
| map({
    customer: .[0].customer.name,
    "order count": length,
    total: (total(.[].lines[]; 0.1) | round2),
    last: (map(.placed_at) | max),
    ids: [.[].id],
  })
| sort_by(-.total)
| .[:10]
