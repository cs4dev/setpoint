//! All database access.

use crate::engine::{Ack, Alert, Limits, Readings, What};
use crate::procedure::{Drawing, Procedure};
use crate::suggest::Suggestion;
use chrono::{DateTime, Utc};
use sqlx::{PgPool, Row, postgres::PgPoolOptions, postgres::PgRow};
use std::time::Duration;

pub type Result<T> = std::result::Result<T, sqlx::Error>;

pub async fn connect(url: &str) -> Result<PgPool> {
    let db = PgPoolOptions::new().max_connections(8).acquire_timeout(Duration::from_secs(3)).connect(url).await?;
    sqlx::migrate!().run(&db).await?;
    Ok(db)
}

fn alert(row: PgRow) -> Result<Alert> {
    let what: &str = row.try_get("what")?;
    let by: Option<String> = row.try_get("ack_by")?;
    let at: Option<DateTime<Utc>> = row.try_get("ack_at")?;
    Ok(Alert {
        id: row.try_get("id")?,
        unit: row.try_get::<i16, _>("unit")? as usize,
        what: What::parse(what).ok_or_else(|| sqlx::Error::Decode(format!("unknown reading {what}").into()))?,
        severity: row.try_get::<i16, _>("severity")? as u8,
        value: tidy(row.try_get("value")?),
        limit: row.try_get("limit_value")?,
        opened_at: row.try_get("opened_at")?,
        closed_at: row.try_get("closed_at")?,
        ack: by.zip(at).map(|(by, at)| Ack { by, at }),
    })
}

/// Stored values have one decimal at most; this drops the noise of the narrower column type.
fn tidy(v: f32) -> f64 {
    (f64::from(v) * 10.).round() / 10.
}

pub async fn open_alerts(db: &PgPool) -> Result<Vec<Alert>> {
    sqlx::query("SELECT * FROM alerts WHERE closed_at IS NULL ORDER BY id").try_map(alert).fetch_all(db).await
}

pub async fn closed_alerts(db: &PgPool) -> Result<Vec<Alert>> {
    sqlx::query("SELECT * FROM alerts WHERE closed_at > now() - INTERVAL '90 days' ORDER BY closed_at DESC, id DESC LIMIT 1000")
        .try_map(alert)
        .fetch_all(db)
        .await
}

pub async fn one_alert(db: &PgPool, id: i64) -> Result<Option<Alert>> {
    sqlx::query("SELECT * FROM alerts WHERE id = $1").bind(id).try_map(alert).fetch_optional(db).await
}

/// Starts from the clock, so that a number given out just before a crash is never used for another alert.
pub async fn next_alert_id(db: &PgPool) -> Result<i64> {
    sqlx::query_scalar("SELECT GREATEST(COALESCE(max(id), 0) + 1, extract(epoch FROM now())::bigint) FROM alerts").fetch_one(db).await
}

/// Writes the alert as it is now, whether or not it was stored before. A stored acknowledgement is never
/// replaced. Returns the acknowledgement that is stored now.
pub async fn save_alert(db: &PgPool, a: &Alert) -> Result<Option<Ack>> {
    let (by, at): (Option<String>, Option<DateTime<Utc>>) = sqlx::query_as(
        "INSERT INTO alerts (id, unit, what, severity, value, limit_value, opened_at, closed_at, ack_by, ack_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (id) DO UPDATE SET severity = excluded.severity, value = excluded.value, limit_value = excluded.limit_value,
             closed_at = excluded.closed_at, ack_by = COALESCE(alerts.ack_by, excluded.ack_by), ack_at = COALESCE(alerts.ack_at, excluded.ack_at)
         RETURNING ack_by, ack_at",
    )
    .bind(a.id)
    .bind(a.unit as i16)
    .bind(a.what.as_str())
    .bind(i16::from(a.severity))
    .bind(a.value as f32)
    .bind(a.limit)
    .bind(a.opened_at)
    .bind(a.closed_at)
    .bind(a.ack.as_ref().map(|k| &k.by))
    .bind(a.ack.as_ref().map(|k| k.at))
    .fetch_one(db)
    .await?;
    Ok(by.zip(at).map(|(by, at)| Ack { by, at }))
}

/// The limits of units that were changed at some time.
pub async fn changed_limits(db: &PgPool) -> Result<Vec<(usize, Limits)>> {
    sqlx::query("SELECT unit, temp_warning, temp_critical, power_warning, power_critical, fan_warning, fan_critical FROM limits")
        .try_map(|r: PgRow| {
            let pair = |at: usize| Ok::<_, sqlx::Error>([r.try_get(at)?, r.try_get(at + 1)?]);
            Ok((r.try_get::<i16, _>(0)? as usize, [pair(1)?, pair(3)?, pair(5)?]))
        })
        .fetch_all(db)
        .await
}

/// One statement, so that either every unit gets its new limits or none does.
pub async fn save_limits(db: &PgPool, limits: &[(usize, Limits)]) -> Result<()> {
    let column = |what: usize, level: usize| limits.iter().map(|(_, l)| l[what][level]).collect::<Vec<_>>();
    sqlx::query(
        "INSERT INTO limits (unit, temp_warning, temp_critical, power_warning, power_critical, fan_warning, fan_critical)
         SELECT * FROM unnest($1::smallint[], $2::float8[], $3::float8[], $4::float8[], $5::float8[], $6::float8[], $7::float8[])
         ON CONFLICT (unit) DO UPDATE SET temp_warning = excluded.temp_warning, temp_critical = excluded.temp_critical,
             power_warning = excluded.power_warning, power_critical = excluded.power_critical,
             fan_warning = excluded.fan_warning, fan_critical = excluded.fan_critical",
    )
    .bind(limits.iter().map(|(unit, _)| *unit as i16).collect::<Vec<_>>())
    .bind(column(0, 0))
    .bind(column(0, 1))
    .bind(column(1, 0))
    .bind(column(1, 1))
    .bind(column(2, 0))
    .bind(column(2, 1))
    .execute(db)
    .await?;
    Ok(())
}

pub async fn save_readings(db: &PgPool, at: DateTime<Utc>, readings: &[(usize, Readings)]) -> Result<()> {
    let column = |k: usize| readings.iter().map(|(_, r)| r[k] as f32).collect::<Vec<_>>();
    sqlx::query("INSERT INTO readings (at, unit, temp, power, fan) SELECT $1, * FROM unnest($2::smallint[], $3::real[], $4::real[], $5::real[])")
        .bind(at)
        .bind(readings.iter().map(|(unit, _)| *unit as i16).collect::<Vec<_>>())
        .bind(column(0))
        .bind(column(1))
        .bind(column(2))
        .execute(db)
        .await?;
    Ok(())
}

/// The last 30 minutes, one point every 10 seconds. Gaps are left out.
pub async fn history(db: &PgPool, unit: usize) -> Result<Vec<(DateTime<Utc>, Readings)>> {
    sqlx::query(
        "SELECT time_bucket('10 seconds', at) AS slot, last(temp, at) AS temp, last(power, at) AS power, last(fan, at) AS fan
         FROM readings WHERE unit = $1 AND at > now() - INTERVAL '30 minutes' GROUP BY slot ORDER BY slot",
    )
    .bind(unit as i16)
    .try_map(|r: PgRow| Ok((r.try_get("slot")?, [tidy(r.try_get("temp")?), tidy(r.try_get("power")?), tidy(r.try_get("fan")?)])))
    .fetch_all(db)
    .await
}

pub async fn save_suggestion(db: &PgPool, alert: i64, s: &Suggestion) -> Result<()> {
    sqlx::query(
        "INSERT INTO suggestions (alert_id, body, read_from, read_to, written_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (alert_id) DO UPDATE SET body = excluded.body, read_from = excluded.read_from, read_to = excluded.read_to, written_at = excluded.written_at",
    )
    .bind(alert)
    .bind(sqlx::types::Json(&s.text))
    .bind(s.read_from)
    .bind(s.read_to)
    .bind(s.written_at)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn suggestion(db: &PgPool, alert: i64) -> Result<Option<Suggestion>> {
    sqlx::query("SELECT * FROM suggestions WHERE alert_id = $1")
        .bind(alert)
        .try_map(|r: PgRow| {
            let sqlx::types::Json(text) = r.try_get("body")?;
            Ok(Suggestion { text, read_from: r.try_get("read_from")?, read_to: r.try_get("read_to")?, written_at: r.try_get("written_at")? })
        })
        .fetch_optional(db)
        .await
}

/// Which of these alerts have a suggestion.
pub async fn with_suggestion(db: &PgPool, alerts: &[i64]) -> Result<Vec<i64>> {
    sqlx::query_scalar("SELECT alert_id FROM suggestions WHERE alert_id = ANY($1)").bind(alerts).fetch_all(db).await
}

pub async fn save_procedure(db: &PgPool, alert: i64, p: &Procedure) -> Result<()> {
    sqlx::query("INSERT INTO procedures (alert_id, body) VALUES ($1, $2) ON CONFLICT (alert_id) DO UPDATE SET body = excluded.body")
        .bind(alert)
        .bind(sqlx::types::Json(p))
        .execute(db)
        .await?;
    Ok(())
}

/// Of open alerts and of those that closed in the last day. Work on a unit can outlast its alert.
pub async fn recent_procedures(db: &PgPool) -> Result<Vec<(i64, Procedure)>> {
    let rows: Vec<(i64, sqlx::types::Json<Procedure>)> = sqlx::query_as(
        "SELECT p.alert_id, p.body FROM procedures p JOIN alerts a ON a.id = p.alert_id WHERE a.closed_at IS NULL OR a.closed_at > now() - INTERVAL '1 day'",
    )
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().map(|(id, body)| (id, body.0)).collect())
}

pub async fn drawing(db: &PgPool) -> Result<Drawing> {
    let row: Option<(i32, String, DateTime<Utc>)> =
        sqlx::query_as("SELECT revision, issued_by, issued_at FROM drawings ORDER BY revision DESC LIMIT 1").fetch_optional(db).await?;
    Ok(row.map_or(Drawing { revision: 1, issued: None }, |(revision, by, at)| Drawing { revision, issued: Some((by, at)) }))
}

/// Returns the drawing that is current now. A try that timed out may have been stored after all; it is not stored twice.
pub async fn issue_drawing(db: &PgPool, revision: i32, by: &str) -> Result<Drawing> {
    sqlx::query("INSERT INTO drawings (revision, issued_by, issued_at) VALUES ($1, $2, now()) ON CONFLICT DO NOTHING")
        .bind(revision)
        .bind(by)
        .execute(db)
        .await?;
    drawing(db).await
}

pub async fn add_session(db: &PgPool, token_hash: &[u8], name: &str, password_key: &[u8]) -> Result<()> {
    sqlx::query("INSERT INTO sessions (token_hash, name, password_key) VALUES ($1, $2, $3)")
        .bind(token_hash)
        .bind(name)
        .bind(password_key)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn session_name(db: &PgPool, token_hash: &[u8], password_key: &[u8]) -> Result<Option<String>> {
    sqlx::query_scalar("SELECT name FROM sessions WHERE token_hash = $1 AND password_key = $2")
        .bind(token_hash)
        .bind(password_key)
        .fetch_optional(db)
        .await
}

/// Also removes the session's push subscriptions.
pub async fn end_session(db: &PgPool, token_hash: &[u8]) -> Result<()> {
    // hard-delete: SPEC AC-75
    sqlx::query("DELETE FROM sessions WHERE token_hash = $1").bind(token_hash).execute(db).await?;
    Ok(())
}

pub struct Subscription {
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
}

pub async fn add_subscription(db: &PgPool, s: &Subscription, token_hash: &[u8]) -> Result<()> {
    sqlx::query(
        "INSERT INTO push_subscriptions (endpoint, p256dh, auth, session_hash) VALUES ($1, $2, $3, $4)
         ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, session_hash = excluded.session_hash",
    )
    .bind(&s.endpoint)
    .bind(&s.p256dh)
    .bind(&s.auth)
    .bind(token_hash)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn remove_subscription(db: &PgPool, endpoint: &str) -> Result<()> {
    // hard-delete: SPEC AC-75, the push service no longer knows this phone
    sqlx::query("DELETE FROM push_subscriptions WHERE endpoint = $1").bind(endpoint).execute(db).await?;
    Ok(())
}

/// Phones whose sign-in still uses the current site password.
pub async fn subscriptions(db: &PgPool, password_key: &[u8]) -> Result<Vec<Subscription>> {
    sqlx::query("SELECT endpoint, p256dh, auth FROM push_subscriptions p JOIN sessions s ON s.token_hash = p.session_hash WHERE s.password_key = $1")
        .bind(password_key)
        .try_map(|r: PgRow| Ok(Subscription { endpoint: r.try_get(0)?, p256dh: r.try_get(1)?, auth: r.try_get(2)? }))
        .fetch_all(db)
        .await
}
