SELECT id, email FROM customers WHERE region = 'emea'
UNION
SELECT id, email FROM customers WHERE region = 'apac'
EXCEPT
SELECT id, email FROM customers WHERE banned = TRUE
INTERSECT
SELECT user_id, email FROM newsletter_subscribers;
