with paid as (
  select customer_id, sum(total_cents) as spend
  from orders
  where status = 'paid'
  group by customer_id
)
select customer_id, spend
from paid
where spend > 0;

with recursive chain as (
  select id, parent_id, 1 as depth
  from categories
  where parent_id is null
  union all
  select child.id, child.parent_id, chain.depth + 1
  from categories as child
  join chain on chain.id = child.parent_id
  where chain.depth < 8
)
select id, depth
from chain;
