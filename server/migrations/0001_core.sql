CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE readings (
    at    timestamptz NOT NULL,
    unit  smallint    NOT NULL,
    temp  real        NOT NULL,
    power real        NOT NULL,
    fan   real        NOT NULL
);
SELECT create_hypertable('readings', by_range('at', INTERVAL '1 day'));
CREATE INDEX readings_unit_at ON readings (unit, at DESC);
SELECT add_retention_policy('readings', INTERVAL '7 days');

CREATE TABLE alerts (
    id          bigint      PRIMARY KEY,
    unit        smallint    NOT NULL,
    what        text        NOT NULL,
    severity    smallint    NOT NULL,
    value       real        NOT NULL,
    limit_value real        NOT NULL,
    opened_at   timestamptz NOT NULL,
    closed_at   timestamptz,
    ack_by      text,
    ack_at      timestamptz
);
-- A reading on a unit can have only one open alert.
CREATE UNIQUE INDEX alerts_one_open ON alerts (unit, what) WHERE closed_at IS NULL;
CREATE INDEX alerts_closed ON alerts (closed_at DESC);

-- Only a hash of the session token is kept. password_key ties a session to the site password it was made with.
CREATE TABLE sessions (
    token_hash   bytea       PRIMARY KEY,
    name         text        NOT NULL,
    password_key bytea       NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE push_subscriptions (
    endpoint     text        PRIMARY KEY,
    p256dh       text        NOT NULL,
    auth         text        NOT NULL,
    session_hash bytea       NOT NULL REFERENCES sessions ON DELETE CASCADE,
    created_at   timestamptz NOT NULL DEFAULT now()
);
