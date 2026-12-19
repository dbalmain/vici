INSERT INTO orders (customer_id, status, total_cents)
VALUES (10, 'open', 2500), (11, 'open', 0);

INSERT INTO orders (customer_id, status, total_cents)
SELECT id, 'paid', 0
FROM customers
WHERE region = 'emea';
