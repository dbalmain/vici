CREATE FUNCTION add_one(i integer) RETURNS integer AS $$
  SELECT i + 1;
$$ LANGUAGE sql;

CREATE FUNCTION greet(name text) RETURNS text AS $body$
BEGIN
  RETURN 'hello ' || name || ' $$ not the end';
END;
$body$ LANGUAGE plpgsql;
