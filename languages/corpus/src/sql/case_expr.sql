select
  id,
  case
    when total_cents >= 10000 then 'large'
    when total_cents >= 1000 then 'medium'
    else 'small'
  end as size_band,
  case status
    when 'paid' then 1
    when 'open' then 0
    else null
  end as settled
from orders;
