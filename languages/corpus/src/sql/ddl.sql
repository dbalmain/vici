CREATE TABLE orders (
  id INT PRIMARY KEY,
  customer_id INT NOT NULL,
  status VARCHAR(16) NOT NULL UNIQUE,
  total_cents INT,
  parent_id INT REFERENCES categories(id),
  CONSTRAINT spend_nonneg CHECK (total_cents >= 0)
);

CREATE UNIQUE INDEX orders_customer_status ON orders (customer_id, status DESC);

ALTER TABLE orders ADD COLUMN placed_at TIMESTAMP;

ALTER TABLE orders DROP COLUMN notes;

ALTER TABLE orders RENAME COLUMN status TO order_status;
