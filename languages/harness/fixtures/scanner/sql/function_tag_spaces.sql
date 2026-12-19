SELECT $t$ok$t$;
CREATE FUNCTION k() RETURNS integer AS
  $$
  SELECT 4;
  $$ LANGUAGE sql;
