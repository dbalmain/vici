-- mixed keyword case on purpose: highlighting must not depend on case
Select
  id,
  'o''brien' As escaped_name,
  `Order` As quoted_name,
  "Order" As ansi_quoted,
  price_cents::INT As price,
  CAST(quantity AS int) As qty,
  COALESCE(discount, 0) As discount,
  $1 As customer_id,
  NULL As missing,
  TRUE As active,
  false As archived,
  1.5 As weight,
  10 As units,
  .5 As fraction,
  1e2 As scientific
From catalog
Where sku <> $2
  And name LIKE 'a%'
  Or note IS NOT NULL
/* trailing note */;
