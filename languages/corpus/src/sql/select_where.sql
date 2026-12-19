-- open orders past their ship window, oldest first
select
  o.id,
  o.customer_id,
  o.total_cents
from orders as o
where o.status = 'open'
  and o.placed_at < '2026-01-01'
  and o.sku ilike 'a%'
order by o.placed_at desc, o.id asc
limit 50 offset 0;
