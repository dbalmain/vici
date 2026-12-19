CREATE FUNCTION f() RETURNS integer AS $outer$
  SELECT 1;
$inner$ $outer$ LANGUAGE sql;

CREATE FUNCTION g() RETURNS integer AS $a$
  SELECT 2;
$ab$ LANGUAGE sql;
