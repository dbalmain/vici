select
  customer_id,
  id,
  total_cents,
  sum(total_cents) over (
    partition by customer_id
    order by placed_at
    rows between unbounded preceding and current row
  ) as running_cents,
  row_number() over (
    partition by customer_id
    order by placed_at desc
  ) as recent_rank,
  count(id) filter (where status = 'paid') as paid_orders
from orders;
