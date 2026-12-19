UPDATE orders
SET status = 'paid', total_cents = total_cents + 100
WHERE id = 42;

DELETE FROM orders
WHERE status = 'abandoned'
  AND placed_at < '2024-01-01';
