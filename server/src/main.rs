mod api;
mod config;
mod engine;
mod procedure;
mod push;
mod store;
mod suggest;

use argon2::{Argon2, PasswordHasher};
use chrono::{SubsecRound, Utc};
use config::Config;
use engine::{Alert, Engine};
use rocket::{
    Build, Request, Rocket,
    fairing::AdHoc,
    fs::{FileServer, NamedFile},
    get,
    http::Header,
    routes,
    tokio::{
        sync::{Mutex, Semaphore, watch},
        time::{Duration, Instant, MissedTickBehavior, interval, timeout},
    },
};
use sqlx::PgPool;
use std::{collections::BTreeMap, io::Read, process::ExitCode, sync::Arc};

/// ponytail: one lock around the floor. 24 units and a few dozen people need no more.
pub struct Live {
    engine: Engine,
    /// Alerts that changed and are not in the database yet, oldest first.
    unsaved: Vec<Alert>,
    /// Units whose last save of limits got no answer: the database may hold limits that are not in use.
    limits_unsure: Vec<usize>,
    /// How far the AI suggestion of each open alert is.
    suggestions: BTreeMap<i64, suggest::Progress>,
    /// Procedures of alerts that are open or closed not long ago.
    procedures: BTreeMap<i64, procedure::Procedure>,
    /// Procedures that are being written, or could not be.
    drafts: BTreeMap<i64, suggest::Progress>,
    drawing: procedure::Drawing,
    /// When AI was asked for a text in the last hour.
    asked: Vec<std::time::Instant>,
}

impl Live {
    async fn save(&mut self, db: &PgPool) -> store::Result<()> {
        if !self.limits_unsure.is_empty() {
            self.limits_unsure.sort_unstable();
            self.limits_unsure.dedup();
            let used: Vec<_> = self.limits_unsure.iter().map(|&u| (u, self.engine.limits[u])).collect();
            in_time(store::save_limits(db, &used)).await?;
            self.limits_unsure.clear();
        }
        while let Some(alert) = self.unsaved.first() {
            let ack = in_time(store::save_alert(db, alert)).await?;
            let saved = self.unsaved.remove(0);
            // A try that timed out may have been stored after all. The database knows who has the alert.
            let open = self.engine.open.iter().find(|a| a.id == saved.id && a.ack.is_none()).cloned();
            if let (Some(open), Some(ack)) = (open, ack) {
                self.engine.acknowledged(Alert { ack: Some(ack), ..open });
            }
        }
        Ok(())
    }
}

/// A database that hangs must not hold up the clock.
pub async fn in_time<T>(work: impl Future<Output = store::Result<T>>) -> store::Result<T> {
    timeout(Duration::from_secs(1), work).await.unwrap_or(Err(sqlx::Error::PoolTimedOut))
}

pub struct Inner {
    config: Config,
    db: PgPool,
    live: Mutex<Live>,
    /// The latest floor and when it was made.
    feed: watch::Sender<(Instant, String)>,
    tries: std::sync::Mutex<api::Tries>,
    checking: Mutex<()>,
    ai: Option<anthropic::Client>,
    ai_turns: Semaphore,
}
type App = Arc<Inner>;

impl Inner {
    /// Sends the current floor to every open screen.
    fn publish(&self, live: &Live) {
        let mut open: Vec<&Alert> = live.engine.open.iter().collect();
        open.sort_by_key(|a| (std::cmp::Reverse(a.severity), a.opened_at, a.id));
        // Screens read a procedure again when its mark changes.
        let mark = |p: &procedure::Procedure| format!("{:?} {} {}", p.state(&live.drawing), p.edit, live.drawing.revision);
        let procedures: BTreeMap<i64, String> = live.procedures.iter().map(|(id, p)| (*id, mark(p))).collect();
        let floor = serde_json::json!({
            "at": Utc::now(),
            "units": live.engine.units(),
            "alerts": open,
            "suggestions": live.suggestions,
            "procedures": procedures,
            "drafts": live.drafts,
            "simulation": live.engine.simulation,
        });
        self.feed.send_replace((Instant::now(), floor.to_string()));
    }
}

/// Every unit reports once a second. This is the only clock.
async fn run_floor(app: App, http: reqwest::Client) {
    let mut clock = interval(Duration::from_secs(1));
    clock.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        clock.tick().await;
        // The database keeps microseconds.
        let now = Utc::now().trunc_subsecs(6);
        let mut live = app.live.lock().await;
        let mut news = vec![];
        let mut opened = vec![];
        for change in live.engine.tick(now) {
            if change.notify {
                news.push(change.alert.clone());
            }
            if change.alert.closed_at.is_none() && !live.suggestions.contains_key(&change.alert.id) {
                opened.push(change.alert.clone());
            }
            live.unsaved.push(change.alert);
        }
        for alert in opened {
            suggest::start(&app, &mut live, &alert);
        }
        let Live { engine, suggestions, .. } = &mut *live;
        suggestions.retain(|id, progress| *progress == suggest::Progress::Writing || engine.open.iter().any(|a| a.id == *id));
        app.publish(&live);
        if !news.is_empty() {
            let (app, http) = (app.clone(), http.clone());
            rocket::tokio::spawn(async move { push::send_to_all(&app.db, &http, &app.config, &news).await });
        }
        if let Err(e) = live.save(&app.db).await {
            log::error!("alerts are not saved yet, trying again: {e}");
        }
        let readings = live.engine.reported(now);
        drop(live);
        if let Err(e) = in_time(store::save_readings(&app.db, now, &readings)).await {
            log::error!("readings lost: {e}");
        }
    }
}

/// Any address the app itself handles gets the app; it shows "This page does not exist" where needed.
#[get("/<_..>", rank = 20)]
async fn page(app: &rocket::State<App>) -> Option<NamedFile> {
    NamedFile::open(app.config.web_dist.join("index.html")).await.ok()
}

#[rocket::catch(default)]
fn problem(status: rocket::http::Status, _request: &Request<'_>) -> String {
    status.reason_lossy().to_owned()
}

fn server(app: App) -> Rocket<Build> {
    let config =
        rocket::Config { address: app.config.bind, port: app.config.port, ip_header: None, cli_colors: false, ..rocket::Config::release_default() };
    let files = FileServer::from(&app.config.web_dist);
    rocket::custom(config)
        .manage(app)
        .mount("/api", api::routes())
        .mount("/", files)
        .mount("/", routes![page])
        .register("/", rocket::catchers![problem])
        .attach(AdHoc::on_response("headers", |request, response| {
            Box::pin(async move {
                let forever = request.uri().path().starts_with("/assets/") && response.status().code == 200;
                response.set_header(Header::new("Cache-Control", if forever { "public, max-age=31536000, immutable" } else { "no-cache" }));
                response.set_header(Header::new(
                    "Content-Security-Policy",
                    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
                ));
                response.set_header(Header::new("Referrer-Policy", "same-origin"));
                // Rocket does not know this file type and would send plain text.
                if request.uri().path() == "/manifest.webmanifest" && response.status().code == 200 {
                    response.set_header(Header::new("Content-Type", "application/manifest+json"));
                }
            })
        }))
}

async fn start() -> Result<(), String> {
    let config = Config::from_env()?;
    let db = store::connect(&config.database_url).await.map_err(|e| format!("Cannot use the database: {e}"))?;
    let read = |e: sqlx::Error| format!("Cannot read alerts and limits: {e}");
    let open = store::open_alerts(&db).await.map_err(read)?;
    let open_ids: Vec<i64> = open.iter().map(|a| a.id).collect();
    let next_id = store::next_alert_id(&db).await.map_err(read)?;
    let mut engine = Engine::new(open, next_id, Utc::now());
    for (unit, limits) in store::changed_limits(&db).await.map_err(read)? {
        if let Some(now) = engine.limits.get_mut(unit) {
            *now = limits;
        }
    }
    let procedures = store::recent_procedures(&db).await.map_err(read)?.into_iter().collect();
    let drawing = store::drawing(&db).await.map_err(read)?;
    let written = store::with_suggestion(&db, &open_ids).await.map_err(read)?;
    let ai = config.ai.then(anthropic::Client::from_env).transpose().map_err(|e| format!("Cannot set up the AI service: {e}"))?;
    if ai.is_none() {
        log::warn!("suggestions: off, because ANTHROPIC_API_KEY is not set");
    }
    let app: App = Arc::new(Inner {
        config,
        db,
        live: Mutex::new(Live {
            engine,
            unsaved: vec![],
            limits_unsure: vec![],
            suggestions: BTreeMap::new(),
            procedures,
            drafts: BTreeMap::new(),
            drawing,
            asked: vec![],
        }),
        feed: watch::Sender::new((Instant::now(), String::new())),
        tries: Default::default(),
        checking: Mutex::new(()),
        ai,
        ai_turns: Semaphore::new(suggest::AT_ONCE),
    });
    {
        let mut live = app.live.lock().await;
        for alert in live.engine.open.clone() {
            if written.contains(&alert.id) {
                live.suggestions.insert(alert.id, suggest::Progress::Ready);
            } else {
                suggest::start(&app, &mut live, &alert);
            }
        }
    }
    let http = push::client().map_err(|e| e.to_string())?;
    let rocket = server(app.clone()).ignite().await.map_err(|e| e.to_string())?;
    log::info!("Setpoint listens on {}:{} for {}", app.config.bind, app.config.port, app.config.public_url);
    let floor = rocket::tokio::spawn(run_floor(app.clone(), http));
    rocket::tokio::select! {
        ended = rocket.launch() => {
            // An alert that opened a moment ago may be on screens and not in the database yet.
            app.live.lock().await.save(&app.db).await.map_err(|e| format!("The last changes are not saved: {e}"))?;
            ended.map(drop).map_err(|e| e.to_string())
        }
        // Without the clock every reading would be old. Stop, so that the service manager starts a fresh server.
        _ = floor => Err("The one-second clock stopped.".into()),
    }
}

/// Reads a password from standard input, so that it never appears in the command history.
fn hash_password() -> Result<String, String> {
    let mut password = String::new();
    std::io::stdin().read_to_string(&mut password).map_err(|e| e.to_string())?;
    let password = password.trim_end_matches(['\r', '\n']);
    if password.chars().count() < 10 {
        return Err("Use at least 10 characters.".into());
    }
    Argon2::default().hash_password(password.as_bytes()).map(|h| h.to_string()).map_err(|e| e.to_string())
}

fn main() -> ExitCode {
    let _ = dotenvy::dotenv();
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info,rocket=error,setpoint::api::_=error,sqlx=warn")).init();
    let result = match std::env::args().nth(1).as_deref() {
        None => rocket::execute(start()),
        Some("hash-password") => hash_password().map(|hash| println!("{hash}")),
        Some("new-vapid-key") => {
            println!("{}", config::new_vapid_key());
            Ok(())
        }
        Some(other) => Err(format!("Unknown command {other}. Use hash-password or new-vapid-key.")),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            log::error!("{e}");
            ExitCode::FAILURE
        }
    }
}
