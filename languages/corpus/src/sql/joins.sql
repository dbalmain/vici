/* customers with a shipped line, and the warehouse that filled it */
select
  c.name,
  o.id,
  li.sku,
  w.code
from customers as c
inner join orders as o on o.customer_id = c.id
left join line_items as li on li.order_id = o.id
join warehouses as w using (warehouse_id)
where c.region = 'emea'
  and li.qty > 0;
