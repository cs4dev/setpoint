-- What AI wrote about an alert. The alert itself never depends on it.
CREATE TABLE suggestions (
    alert_id   bigint      PRIMARY KEY REFERENCES alerts,
    body       jsonb       NOT NULL,
    read_from  timestamptz NOT NULL,
    read_to    timestamptz NOT NULL,
    written_at timestamptz NOT NULL
);
