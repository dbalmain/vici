select
  customer_id,
  count(id) as orders,
  sum(total_cents) as spend
from orders
where status = 'paid'
group by customer_id
having count(id) > 2
  and sum(total_cents) >= 10000;
