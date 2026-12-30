//! HTTP routes. Everything except signing in and the health check needs a session.

use crate::{
    App, Live,
    engine::{Ack, Alert, Fault, Limits, Readings, SPEEDS, UNITS, original_limits},
    in_time,
    procedure::{self, LONGEST_STEP, State as Stage},
    push,
    store::{self, Subscription},
    suggest,
};
use argon2::{Argon2, PasswordVerifier, password_hash::phc::PasswordHash};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use chrono::{DateTime, Utc};
use rocket::{
    Request, Route, Shutdown, State, delete, get,
    http::{Cookie, CookieJar, Method, SameSite, Status},
    outcome::Outcome,
    post,
    request::{self, FromRequest},
    response::stream::{Event, EventStream},
    routes,
    serde::json::Json,
    tokio::{select, task},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    net::{IpAddr, Ipv6Addr},
    time::{Duration, Instant},
};

const COOKIE: &str = "setpoint";
const LONGEST_NAME: usize = 40;

#[derive(Serialize)]
pub struct Problem {
    error: String,
    /// What is wrong with each field of a form.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    fields: BTreeMap<String, String>,
}
type Failure = (Status, Json<Problem>);
type Answer<T> = Result<Json<T>, Failure>;

fn fail(status: Status, text: impl Into<String>) -> Failure {
    (status, Json(Problem { error: text.into(), fields: BTreeMap::new() }))
}

fn database_failure(e: sqlx::Error) -> Failure {
    log::error!("database: {e}");
    fail(Status::ServiceUnavailable, "Setpoint cannot reach its database. Try again in a moment.")
}

/// The signed-in person.
pub struct User {
    name: String,
    token_hash: Vec<u8>,
}

#[rocket::async_trait]
impl<'r> FromRequest<'r> for User {
    type Error = ();

    async fn from_request(request: &'r Request<'_>) -> request::Outcome<User, ()> {
        let Some(app) = request.rocket().state::<App>() else { return Outcome::Error((Status::InternalServerError, ())) };
        let Some(cookie) = request.cookies().get(COOKIE) else { return Outcome::Error((Status::Unauthorized, ())) };
        // Browsers say where a request comes from. Another site must not act with this person's sign-in.
        let from = request.headers().get_one("Sec-Fetch-Site").unwrap_or("same-origin");
        if request.method() != Method::Get && from != "same-origin" {
            return Outcome::Error((Status::Forbidden, ()));
        }
        let token_hash = Sha256::digest(cookie.value()).to_vec();
        match in_time(store::session_name(&app.db, &token_hash, &app.config.password_key)).await {
            Ok(Some(name)) => Outcome::Success(User { name, token_hash }),
            Ok(None) => Outcome::Error((Status::Unauthorized, ())),
            Err(e) => {
                log::error!("database: {e}");
                Outcome::Error((Status::ServiceUnavailable, ()))
            }
        }
    }
}

/// Where a request came from. The server listens on this machine only, behind an HTTPS proxy that appends the
/// real address, so the last entry is the one the proxy wrote. Earlier entries can be made up by the sender.
pub struct Caller(IpAddr);

#[rocket::async_trait]
impl<'r> FromRequest<'r> for Caller {
    type Error = ();

    async fn from_request(request: &'r Request<'_>) -> request::Outcome<Caller, ()> {
        let direct = request.remote().map_or(IpAddr::from([0, 0, 0, 0]), |r| r.ip());
        let forwarded = request.headers().get("X-Forwarded-For").last().and_then(|v| v.rsplit(',').next()).and_then(|v| v.trim().parse().ok());
        Outcome::Success(Caller(match forwarded.filter(|_| direct.is_loopback()).unwrap_or(direct).to_canonical() {
            // One IPv6 customer owns a whole /64, so it counts as one address.
            IpAddr::V6(v6) => Ipv6Addr::from(u128::from(v6) >> 64 << 64).into(),
            v4 => v4,
        }))
    }
}

/// Slows down repeated wrong passwords from one address: free for the first five, then 2, 4, 8 … up to 5 minutes.
/// ponytail: kept in memory, so a restart clears it. Move it to the database if several servers ever run.
#[derive(Default)]
pub struct Tries(HashMap<IpAddr, (u32, Instant)>);

impl Tries {
    fn wait(&self, ip: IpAddr, now: Instant) -> Option<u64> {
        let (count, last) = self.0.get(&ip)?;
        let pause = Duration::from_secs(2u64.pow(count.checked_sub(4)?.min(9)).min(300));
        let left = pause.checked_sub(now.duration_since(*last))?;
        (!left.is_zero()).then(|| left.as_secs() + 1)
    }

    fn wrong(&mut self, ip: IpAddr, now: Instant) {
        self.0.retain(|_, (_, last)| now.duration_since(*last) < Duration::from_secs(3600));
        let entry = self.0.entry(ip).or_insert((0, now));
        *entry = (entry.0 + 1, now);
    }
}

#[derive(Deserialize)]
struct SignIn {
    name: String,
    password: String,
}

#[derive(Serialize)]
struct Me {
    name: String,
    timezone: String,
    push_key: String,
    /// Whether there is an AI key.
    ai: bool,
}

fn me(app: &App, name: String) -> Json<Me> {
    Json(Me { name, timezone: app.config.timezone.clone(), push_key: app.config.vapid_public_key(), ai: app.ai.is_some() })
}

#[post("/session", data = "<form>")]
async fn sign_in(app: &State<App>, caller: Caller, jar: &CookieJar<'_>, form: Json<SignIn>) -> Answer<Me> {
    let SignIn { name, password } = form.into_inner();
    let name = name.trim().to_owned();
    if name.is_empty() {
        return Err(fail(Status::UnprocessableEntity, "Enter your name."));
    }
    if name.chars().count() > LONGEST_NAME || name.chars().any(char::is_control) {
        return Err(fail(Status::UnprocessableEntity, format!("Use a name of up to {LONGEST_NAME} characters.")));
    }
    // One password check at a time: each needs about 19 MB, and a flood must not take the server down.
    // The wait is looked up before queueing too, so that a flood from one address does not hold up everyone else.
    let slow_down = || match app.tries.lock().unwrap_or_else(|e| e.into_inner()).wait(caller.0, Instant::now()) {
        Some(seconds) => Err(fail(Status::TooManyRequests, format!("Too many wrong passwords. Try again in {seconds} seconds."))),
        None => Ok(()),
    };
    slow_down()?;
    let checking = app.checking.lock().await;
    slow_down()?;
    let hash = app.config.password_hash.clone();
    let right = task::spawn_blocking(move || {
        PasswordHash::new(&hash).is_ok_and(|hash| Argon2::default().verify_password(password.as_bytes(), &hash).is_ok())
    })
    .await
    .unwrap_or(false);
    if !right {
        app.tries.lock().unwrap_or_else(|e| e.into_inner()).wrong(caller.0, Instant::now());
        return Err(fail(Status::Unauthorized, "That password is not correct. Check it and try again."));
    }
    drop(checking);
    app.tries.lock().unwrap_or_else(|e| e.into_inner()).0.remove(&caller.0);

    let token = B64.encode(rand::random::<[u8; 32]>());
    store::add_session(&app.db, &Sha256::digest(&token), &name, &app.config.password_key).await.map_err(database_failure)?;
    remember(app, jar, token);
    Ok(me(app, name))
}

fn remember(app: &App, jar: &CookieJar<'_>, token: String) {
    let secure = app.config.secure_cookies();
    // 400 days is the longest a browser allows. Every visit starts it again.
    let cookie = Cookie::build((COOKIE, token)).path("/").http_only(true).same_site(SameSite::Lax).secure(secure);
    jar.add(cookie.max_age(rocket::time::Duration::days(400)));
}

#[get("/session")]
fn who(app: &State<App>, user: User, jar: &CookieJar<'_>) -> Json<Me> {
    if let Some(token) = jar.get(COOKIE).map(|c| c.value().to_owned()) {
        remember(app, jar, token);
    }
    me(app, user.name)
}

#[delete("/session")]
async fn sign_out(app: &State<App>, user: User, jar: &CookieJar<'_>) -> Result<Status, Failure> {
    store::end_session(&app.db, &user.token_hash).await.map_err(database_failure)?;
    jar.remove(Cookie::build(COOKIE).path("/"));
    Ok(Status::NoContent)
}

/// The whole floor, once a second and after every change.
#[get("/events")]
fn events<'a>(app: &'a State<App>, user: User, mut end: Shutdown) -> EventStream![Event + 'a] {
    let mut feed = app.feed.subscribe();
    EventStream! {
        loop {
            // Signing out ends the feed in every open tab. A database error does not.
            if matches!(in_time(store::session_name(&app.db, &user.token_hash, &app.config.password_key)).await, Ok(None)) {
                break;
            }
            let (made, floor) = feed.borrow_and_update().clone();
            // An old floor must not arrive as if it were new.
            if !floor.is_empty() && made.elapsed() < Duration::from_secs(3) {
                yield Event::data(floor);
            }
            select! {
                changed = feed.changed() => if changed.is_err() { break },
                _ = &mut end => break,
            }
        }
    }
}

/// Closed alerts from the last 90 days, newest first. Open ones arrive with the live feed.
#[get("/alerts/closed")]
async fn closed(app: &State<App>, _user: User) -> Answer<Vec<Alert>> {
    // Waiting for the lock lets the clock finish storing an alert that has just closed. What it could not store is
    // added below. The lock is free again before the query, so that slow reading never holds up the clock.
    let waiting: Vec<Alert> = app.live.lock().await.unsaved.iter().filter(|a| a.closed_at.is_some()).cloned().collect();
    let mut closed = in_time(store::closed_alerts(&app.db)).await.map_err(database_failure)?;
    for alert in waiting {
        closed.retain(|a| a.id != alert.id);
        closed.insert(0, alert);
    }
    Ok(Json(closed))
}

#[get("/alerts/<id>")]
async fn one(app: &State<App>, _user: User, id: i64) -> Answer<Alert> {
    let held = {
        let live = app.live.lock().await;
        live.engine.open.iter().find(|a| a.id == id).or_else(|| live.unsaved.iter().rfind(|a| a.id == id)).cloned()
    };
    if let Some(alert) = held {
        return Ok(Json(alert));
    }
    in_time(store::one_alert(&app.db, id)).await.map_err(database_failure)?.map(Json).ok_or_else(|| fail(Status::NotFound, "There is no such alert."))
}

/// What AI wrote about an alert, or null.
#[get("/alerts/<id>/suggestion")]
async fn suggestion(app: &State<App>, _user: User, id: i64) -> Answer<Option<suggest::Suggestion>> {
    in_time(store::suggestion(&app.db, id)).await.map(Json).map_err(database_failure)
}

/// Tries again after a failure. Does nothing while one is being written or once it is there.
#[post("/alerts/<id>/suggestion")]
async fn suggest_again(app: &State<App>, _user: User, id: i64) -> Result<Status, Failure> {
    let mut live = app.live.lock().await;
    let Some(alert) = live.engine.open.iter().find(|a| a.id == id).cloned() else {
        return Err(fail(Status::Conflict, "This alert has already closed."));
    };
    if live.suggestions.get(&id) == Some(&suggest::Progress::Failed) {
        suggest::start(app, &mut live, &alert);
        app.publish(&live);
    }
    Ok(Status::NoContent)
}

/// The steps for an alert, or null. The live feed says when to read them again.
#[get("/alerts/<id>/procedure")]
async fn read_procedure(app: &State<App>, _user: User, id: i64) -> Json<Option<procedure::View>> {
    let live = app.live.lock().await;
    Json(live.procedures.get(&id).map(|p| p.view(&live.drawing)))
}

/// Writes a draft. Does nothing while one is being written or once there is one, unless that was rejected.
#[post("/alerts/<id>/procedure")]
async fn draft_procedure(app: &State<App>, _user: User, id: i64) -> Result<Status, Failure> {
    if app.ai.is_none() {
        return Err(fail(Status::Conflict, "Drafting needs an AI key, and none is set."));
    }
    let mut live = app.live.lock().await;
    let Some(alert) = live.engine.open.iter().find(|a| a.id == id).cloned() else {
        return Err(fail(Status::Conflict, "This alert has already closed."));
    };
    if !procedure::has_procedure(&alert) {
        return Err(fail(Status::UnprocessableEntity, "There is no procedure for this kind of alert."));
    }
    let old = live.procedures.get(&id);
    if live.drafts.get(&id) == Some(&suggest::Progress::Writing) || old.is_some_and(|p| p.state(&live.drawing) != Stage::Rejected) {
        return Ok(Status::NoContent);
    }
    let edit = old.map_or(0, |p| p.edit) + 1;
    if !procedure::start(app, &mut live, &alert, edit) {
        return Err(fail(Status::TooManyRequests, "AI has written its limit for this hour. Try again later."));
    }
    app.publish(&live);
    Ok(Status::NoContent)
}

/// What a person does with a procedure. `edit` is the one on their screen.
#[derive(Deserialize)]
struct Act {
    edit: u32,
    action: Action,
    /// Which step to change.
    #[serde(default)]
    step: usize,
    #[serde(default)]
    text: String,
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Action {
    Change,
    Remove,
    Restore,
    Approve,
    Reject,
    Done,
    Undo,
}

/// Nothing is kept unless the person saw the latest text and the database has the result.
#[post("/alerts/<id>/procedure/act", data = "<act>")]
async fn act_on_procedure(app: &State<App>, user: User, id: i64, act: Json<Act>) -> Answer<procedure::View> {
    let mut live = app.live.lock().await;
    let Some(old) = live.procedures.get(&id) else { return Err(fail(Status::NotFound, "There is no such procedure.")) };
    let (stage, now) = (old.state(&live.drawing), Utc::now());
    let needs = match act.action {
        Action::Change | Action::Remove | Action::Restore | Action::Reject => stage == Stage::Draft,
        Action::Approve => matches!(stage, Stage::Draft | Stage::Review),
        Action::Done | Action::Undo => stage == Stage::Approved,
    };
    if act.edit != old.edit || !needs {
        return Err(fail(Status::Conflict, "This procedure has just changed. Read it again before you go on."));
    }
    let refused = |text: &str| fail(Status::UnprocessableEntity, text);
    let new = match act.action {
        Action::Approve => old.approve(&user.name, &live.drawing, now).ok_or_else(|| refused("Some steps still need attention."))?,
        Action::Reject => old.reject(&user.name, now),
        Action::Done | Action::Undo => old.tick(&user.name, act.action == Action::Undo, now).ok_or_else(|| refused("There is no such step."))?,
        Action::Change | Action::Remove | Action::Restore => {
            let mut new = old.clone();
            new.edit += 1;
            let step = new.steps.get_mut(act.step).ok_or_else(|| refused("There is no such step."))?;
            if act.action == Action::Change {
                let text = act.text.trim();
                if text.is_empty() || text.chars().count() > LONGEST_STEP || text.chars().any(char::is_control) {
                    return Err(refused(&format!("Write one line of up to {LONGEST_STEP} characters.")));
                }
                if text != step.text {
                    step.text = text.to_owned();
                    step.changed_by = Some(user.name);
                }
            } else {
                step.removed = act.action == Action::Remove;
            }
            new
        }
    };
    in_time(store::save_procedure(&app.db, id, &new)).await.map_err(database_failure)?;
    let view = new.view(&live.drawing);
    live.procedures.insert(id, new);
    app.publish(&live);
    Ok(Json(view))
}

#[derive(Deserialize)]
struct NewDrawing {
    /// The revision on the person's screen, so that two clicks do not make two drawings.
    after: String,
}

/// Issues the next revision of the sample cooling drawing. Every procedure approved for an earlier one stops counting.
#[post("/drawing", data = "<new>")]
async fn new_drawing(app: &State<App>, user: User, new: Json<NewDrawing>) -> Result<Status, Failure> {
    let mut live = app.live.lock().await;
    if new.after == procedure::letter(live.drawing.revision) {
        live.drawing = in_time(store::issue_drawing(&app.db, live.drawing.revision + 1, &user.name)).await.map_err(database_failure)?;
        app.publish(&live);
    }
    Ok(Status::NoContent)
}

/// Records who has the alert. The first person wins; anyone later is told who that was.
/// It answers only after the database has it, so "taken" on a phone is always true.
#[post("/alerts/<id>/acknowledge")]
async fn acknowledge(app: &State<App>, user: User, id: i64) -> Answer<Ack> {
    let mut live = app.live.lock().await;
    // First, because this can bring back the name from an earlier try that timed out.
    live.save(&app.db).await.map_err(database_failure)?;
    let Some(alert) = live.engine.open.iter().find(|a| a.id == id).cloned() else {
        return Err(fail(Status::Conflict, "This alert has already closed."));
    };
    if let Some(ack) = alert.ack {
        return Ok(Json(ack));
    }
    let taken = Alert { ack: Some(Ack { by: user.name, at: Utc::now() }), ..alert.clone() };
    // An earlier try may have been stored after its sender gave up. The stored name is the one that counts.
    let ack = match in_time(store::save_alert(&app.db, &taken)).await {
        Ok(ack) => ack,
        Err(e) => {
            // Stored or not? The next save asks the database, so every screen ends up with the truth.
            live.unsaved.push(alert);
            return Err(database_failure(e));
        }
    };
    live.engine.acknowledged(Alert { ack: ack.clone(), ..taken });
    app.publish(&live);
    ack.map(Json).ok_or_else(|| fail(Status::InternalServerError, "Not stored. Try again."))
}

#[get("/units/<unit>/history")]
async fn history(app: &State<App>, _user: User, unit: usize) -> Answer<Vec<(DateTime<Utc>, Readings)>> {
    if unit >= UNITS {
        return Err(fail(Status::NotFound, "There is no such unit."));
    }
    store::history(&app.db, unit).await.map(Json).map_err(database_failure)
}

/// The units in a request, in order and without repeats.
fn chosen(units: &[usize]) -> Result<Vec<usize>, Failure> {
    let mut units = units.to_vec();
    units.sort_unstable();
    units.dedup();
    if units.is_empty() || units.iter().any(|&u| u >= UNITS) {
        return Err(fail(Status::UnprocessableEntity, "Select at least one unit."));
    }
    Ok(units)
}

#[derive(Deserialize)]
struct NewLimits {
    units: Vec<usize>,
    /// Null keeps each unit's own value.
    limits: [[Option<f64>; 2]; 3],
}

/// Changes limits for all the given units, or for none. Answers with the limits of each unit, in order.
#[post("/limits", data = "<new>")]
async fn change_limits(app: &State<App>, _user: User, new: Json<NewLimits>) -> Answer<Vec<Limits>> {
    let units = chosen(&new.units)?;
    let mut live = app.live.lock().await;
    let edited = live
        .engine
        .edited_limits(&units, &new.limits)
        .map_err(|fields| (Status::UnprocessableEntity, Json(Problem { error: "Nothing has been saved.".into(), fields })))?;
    use_limits(app, &mut live, &units, edited).await
}

#[derive(Deserialize)]
struct SomeUnits {
    units: Vec<usize>,
}

#[post("/limits/original", data = "<of>")]
async fn restore_limits(app: &State<App>, _user: User, of: Json<SomeUnits>) -> Answer<Vec<Limits>> {
    let units = chosen(&of.units)?;
    let mut live = app.live.lock().await;
    let original = units.iter().map(|&u| original_limits(u)).collect();
    use_limits(app, &mut live, &units, original).await
}

/// Stores first, then uses. The next reading is the first one judged by the new limits.
async fn use_limits(app: &App, live: &mut Live, units: &[usize], limits: Vec<Limits>) -> Answer<Vec<Limits>> {
    let changed: Vec<_> = units.iter().copied().zip(limits.iter().copied()).collect();
    if let Err(e) = in_time(store::save_limits(&app.db, &changed)).await {
        live.limits_unsure.extend(units);
        return Err(database_failure(e));
    }
    for (unit, limits) in changed {
        live.engine.limits[unit] = limits;
    }
    app.publish(live);
    Ok(Json(limits))
}

#[derive(Deserialize)]
struct NewFault {
    units: Vec<usize>,
    fault: Fault,
}

#[post("/simulation/faults", data = "<new>")]
async fn start_fault(app: &State<App>, user: User, new: Json<NewFault>) -> Result<Status, Failure> {
    let units = chosen(&new.units)?;
    let mut live = app.live.lock().await;
    live.engine.start_fault(&units, new.fault, &user.name, Utc::now());
    app.publish(&live);
    Ok(Status::NoContent)
}

/// Stops the fault on one unit, or all of them when no unit is named.
#[delete("/simulation/faults?<unit>")]
async fn stop_faults(app: &State<App>, user: User, unit: Option<usize>) -> Status {
    let mut live = app.live.lock().await;
    live.engine.stop_faults(unit, &user.name, Utc::now());
    app.publish(&live);
    Status::NoContent
}

#[derive(Deserialize)]
struct Playback {
    speed: u32,
    paused: bool,
}

#[post("/simulation", data = "<to>")]
async fn playback(app: &State<App>, _user: User, to: Json<Playback>) -> Result<Status, Failure> {
    if !SPEEDS.contains(&to.speed) {
        return Err(fail(Status::UnprocessableEntity, "The speed is 1, 10 or 30."));
    }
    let mut live = app.live.lock().await;
    let Some(sim) = &mut live.engine.simulation else { return Err(fail(Status::Conflict, "No simulation is running.")) };
    sim.speed = to.speed;
    sim.paused = to.paused;
    app.publish(&live);
    Ok(Status::NoContent)
}

#[delete("/simulation")]
async fn end_simulation(app: &State<App>, _user: User) -> Status {
    let mut live = app.live.lock().await;
    live.engine.end();
    app.publish(&live);
    Status::NoContent
}

#[derive(Deserialize)]
struct NewSubscription {
    endpoint: String,
    keys: Keys,
}

#[derive(Deserialize)]
struct Keys {
    p256dh: String,
    auth: String,
}

#[post("/push", data = "<new>")]
async fn subscribe(app: &State<App>, user: User, new: Json<NewSubscription>) -> Result<Status, Failure> {
    let NewSubscription { endpoint, keys: Keys { p256dh, auth } } = new.into_inner();
    let subscription = Subscription { endpoint, p256dh, auth };
    if !push::valid(&subscription) {
        return Err(fail(Status::UnprocessableEntity, "This browser's notification service is not supported."));
    }
    store::add_subscription(&app.db, &subscription, &user.token_hash).await.map_err(database_failure)?;
    Ok(Status::NoContent)
}

#[get("/health")]
async fn health(app: &State<App>) -> Result<&'static str, Failure> {
    sqlx::query("SELECT 1").execute(&app.db).await.map_err(database_failure)?;
    Ok("ok")
}

pub fn routes() -> Vec<Route> {
    routes![
        sign_in,
        who,
        sign_out,
        events,
        closed,
        one,
        acknowledge,
        suggestion,
        suggest_again,
        read_procedure,
        draft_procedure,
        act_on_procedure,
        new_drawing,
        history,
        start_fault,
        stop_faults,
        playback,
        end_simulation,
        subscribe,
        health,
        change_limits,
        restore_limits
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wrong_passwords_are_slowed_down_per_address() {
        let (mut tries, start) = (Tries::default(), Instant::now());
        let (guesser, colleague) = (IpAddr::from([203, 0, 113, 1]), IpAddr::from([203, 0, 113, 2]));
        for _ in 0..4 {
            tries.wrong(guesser, start);
        }
        assert_eq!(tries.wait(guesser, start + Duration::from_secs(1)), None);
        for _ in 0..6 {
            tries.wrong(guesser, start);
        }
        assert!(tries.wait(guesser, start).is_some_and(|s| s > 60));
        assert_eq!(tries.wait(guesser, start + Duration::from_secs(301)), None);
        assert_eq!(tries.wait(colleague, start), None);
    }
}
