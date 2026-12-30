-- The steps written for an alert, who approved them and how far the technician is.
CREATE TABLE procedures (
    alert_id bigint PRIMARY KEY REFERENCES alerts,
    body     jsonb  NOT NULL
);

-- Revisions of the sample cooling drawing. The highest one is current; without a row it is the first.
CREATE TABLE drawings (
    revision  integer     PRIMARY KEY,
    issued_by text        NOT NULL,
    issued_at timestamptz NOT NULL
);
