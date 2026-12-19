select id, total_cents
from orders
where customer_id in (
  select id
  from customers
  where region = 'emea'
)
  and total_cents > (
    select avg(total_cents)
    from orders
    where status = 'paid'
  )
  and exists (
    select 1
    from line_items as li
    where li.order_id = orders.id
  );
