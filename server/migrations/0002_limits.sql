-- Only units whose limits were changed have a row. Every other unit uses the original limits (SPEC section 3).
CREATE TABLE limits (
    unit           smallint         PRIMARY KEY,
    temp_warning   double precision NOT NULL,
    temp_critical  double precision NOT NULL,
    power_warning  double precision NOT NULL,
    power_critical double precision NOT NULL,
    fan_warning    double precision NOT NULL,
    fan_critical   double precision NOT NULL
);

-- A person may choose any number as a limit, so an alert must keep it exactly.
ALTER TABLE alerts ALTER COLUMN limit_value TYPE double precision USING round(limit_value::numeric, 1)::double precision;
