CREATE FUNCTION outer_fn() RETURNS void AS $outer$
  CREATE FUNCTION inner_fn() RETURNS integer AS 'SELECT 1' LANGUAGE sql;
$outer$ LANGUAGE sql;
