//! A likely cause for each alert, written by Claude. It reads the floor and writes text. Nothing here can open,
//! close, acknowledge or grade an alert (AC-34).

use crate::{
    App, Live,
    engine::{self, Alert, Readings, UnitNow},
    in_time, store,
};
use anthropic::types::beta::messages::{BetaEffortLevel, BetaMessageParam, BetaOutputConfig, MessageCreateParams};
use chrono::{DateTime, Utc};
use rocket::tokio::{self, time::timeout};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::{
    fmt::Write,
    time::{Duration, Instant},
};

type History = Vec<(DateTime<Utc>, Readings)>;

pub const MODEL: &str = "claude-haiku-5-5";
/// Then it counts as failed (SPEC section 3).
const TIME_LIMIT: Duration = Duration::from_secs(30);
pub const AT_ONCE: usize = 8;
/// Every suggestion costs money and anyone who signs in can start faults, so there is an hourly limit.
const PER_HOUR: usize = 60;
const LONGEST: usize = 700;

#[derive(Clone, Copy, PartialEq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Progress {
    Writing,
    Ready,
    Failed,
}

// The comments on the fields go to the model.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Text {
    /// What the readings show has changed on this unit and near it, in one to three short sentences. Facts only, no causes.
    pub changed: String,
    /// One or two possible causes, the most likely first. One short sentence each.
    pub causes: Vec<String>,
    /// What a technician should look at first, in one sentence that starts with "Check". Name the unit.
    pub check_first: String,
    /// The most likely cause for a manager who does not know the equipment: one sentence, worded as a possibility, without numbers or unit names.
    pub plain_cause: String,
}

#[derive(Serialize)]
pub struct Suggestion {
    #[serde(flatten)]
    pub text: Text,
    /// The readings it used.
    pub read_from: DateTime<Utc>,
    pub read_to: DateTime<Utc>,
    pub written_at: DateTime<Utc>,
}

const TASK: &str = "\
You help the people who keep a data center running. An alert has opened, and you suggest what may have caused it.

The floor has four lanes, A to D. Each lane is a row of six units: a cooling unit (for example Cooling B1), four racks \
(Rack B-01 to B-04), and a second cooling unit (Cooling B2). Cooling units send cold air to the racks in their own lane, \
mostly to the nearest ones. When one cooling unit weakens, the other one in the lane speeds up to help. For a rack, \
temperature is the air entering it.

You get the alert, the limits, and readings of the whole lane from the last 30 minutes. Times count back from now.

- Look for what changed first. A hot rack is often the result of a problem on a cooling unit near it.
- Use only what the readings show. You know nothing about repairs, age or earlier faults, so do not mention them.
- If the readings do not point to a cause, say so in the first cause.
- Nobody has confirmed a cause. Word causes as possibilities.
- Write short, plain sentences, with units as people see them: °C, kW, rpm. Say how long ago something happened, in seconds when it is less than a minute (\"20 seconds\", never \"0.3 minutes\"), and never a clock time.";

/// "20 seconds" or "4.5 minutes": the model repeats times as it reads them.
fn ago(at: DateTime<Utc>, now: DateTime<Utc>) -> String {
    match (now - at).num_seconds() {
        s if s < 60 => format!("{s} seconds"),
        s => format!("{:.1} minutes", s as f64 / 60.),
    }
}

/// What the model is told. It holds unit names, readings and limits: never a person's name (AC-35).
fn facts(alert: &Alert, units: &[UnitNow], open: &[Alert], lane: &[(usize, History)], now: DateTime<Utc>) -> String {
    let mut out = format!(
        "Alert: {}. {}. It is a {} alert.\n\nOther open alerts:\n",
        alert.title(),
        alert.detail(),
        if alert.severity == 2 { "critical" } else { "warning" }
    );
    for a in open.iter().filter(|a| a.id != alert.id) {
        let _ = writeln!(out, "- {}. {}. Opened {} ago.", a.title(), a.detail(), ago(a.opened_at, now));
    }
    if open.iter().all(|a| a.id == alert.id) {
        out.push_str("- none\n");
    }
    for (unit, history) in lane {
        let Some(u) = units.get(*unit) else { continue };
        let [[tw, tc], [pw, pc], [fw, fc]] = u.limits;
        let _ = writeln!(
            out,
            "\n{} ({})\nLimits, warning and critical: temperature above {tw} and {tc} °C, power above {pw} and {pc} kW, fan below {fw} and {fc} rpm\nhow long ago | °C | kW | rpm",
            u.name,
            engine::place(*unit)
        );
        for (at, r) in thin(history, now) {
            let _ = writeln!(out, "{} | {} | {} | {}", ago(*at, now), r[0], r[1], r[2]);
        }
        match u.readings {
            Some(r) => writeln!(out, "now | {} | {} | {}", r[0], r[1], r[2]),
            None => writeln!(out, "now | this unit has stopped reporting"),
        }
        .ok();
    }
    out
}

/// Every stored point of the last 2 minutes, and one in twelve before that.
fn thin(history: &[(DateTime<Utc>, Readings)], now: DateTime<Utc>) -> impl Iterator<Item = &(DateTime<Utc>, Readings)> {
    history.iter().enumerate().filter(move |(i, (at, _))| i % 12 == 0 || (now - at).num_seconds() <= 120).map(|(_, point)| point)
}

/// Refuses empty and endless text. More than two causes become two.
fn checked(mut text: Text) -> Option<Text> {
    text.causes.retain(|c| !c.trim().is_empty());
    text.causes.truncate(2);
    let good = |t: &String| !t.trim().is_empty() && t.chars().count() <= LONGEST;
    let all = !text.causes.is_empty() && text.causes.iter().all(good) && [&text.changed, &text.check_first, &text.plain_cause].into_iter().all(good);
    all.then_some(text)
}

/// Counts one more request to the AI service, or says that this hour's limit is used up.
pub fn may_ask(live: &mut Live) -> bool {
    live.asked.retain(|at| at.elapsed() < Duration::from_secs(3600));
    if live.asked.len() >= PER_HOUR {
        log::warn!("AI: {PER_HOUR} texts were asked for in the last hour, so no more for now");
        return false;
    }
    live.asked.push(Instant::now());
    true
}

/// Starts writing, unless there is no AI key or this hour's limit is used up. The alert works either way.
pub fn start(app: &App, live: &mut Live, alert: &Alert) {
    if app.ai.is_none() {
        return;
    }
    if !may_ask(live) {
        live.suggestions.insert(alert.id, Progress::Failed);
        return;
    }
    live.suggestions.insert(alert.id, Progress::Writing);
    let (app, alert, units, open) = (app.clone(), alert.clone(), live.engine.units(), live.engine.open.clone());
    tokio::spawn(async move {
        let result = timeout(TIME_LIMIT, write(&app, &alert, &units, &open)).await.unwrap_or_else(|_| Err("no answer in time".into()));
        let mut live = app.live.lock().await;
        // Stored first, so that "ready" on a screen always has a text behind it.
        let stored = match result {
            Ok(s) => in_time(store::save_suggestion(&app.db, alert.id, &s)).await.map_err(|e| e.to_string()),
            Err(e) => Err(e),
        };
        if let Err(e) = &stored {
            log::error!("suggestions: nothing written for alert {}: {e}", alert.id);
        }
        live.suggestions.insert(alert.id, if stored.is_ok() { Progress::Ready } else { Progress::Failed });
        app.publish(&live);
    });
}

async fn write(app: &App, alert: &Alert, units: &[UnitNow], open: &[Alert]) -> Result<Suggestion, String> {
    let ai = app.ai.as_ref().ok_or("there is no AI key")?;
    let _turn = app.ai_turns.acquire().await.map_err(|e| e.to_string())?;
    let first = alert.unit / 6 * 6;
    let mut lane = vec![];
    for unit in first..first + 6 {
        lane.push((unit, store::history(&app.db, unit).await.map_err(|e| e.to_string())?));
    }
    let read_to = Utc::now();
    let read_from = lane.iter().filter_map(|(_, h)| h.first()).map(|(at, _)| *at).min().unwrap_or(read_to);
    let params = MessageCreateParams::new(MODEL, [BetaMessageParam::user(facts(alert, units, open, &lane, read_to))], 8000)
        .system(TASK)
        .output_config(BetaOutputConfig::new().effort(BetaEffortLevel::Low));
    let reply = ai.beta().messages().parse::<Text>(params).await.map_err(|e| e.to_string())?;
    log::info!("suggestions: alert {} used {} tokens in, {} out", alert.id, reply.message.usage.input_tokens, reply.message.usage.output_tokens);
    let text = checked(reply.parsed_output.map_err(|e| e.to_string())?).ok_or("the text was empty or too long")?;
    Ok(Suggestion { text, read_from, read_to, written_at: Utc::now() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{Ack, Engine, What};

    #[test]
    fn the_model_gets_the_lane_and_never_a_name() {
        let now = Utc::now();
        let alert = |id, unit, what, value, limit| Alert {
            id,
            unit,
            what,
            severity: 1,
            value,
            limit,
            opened_at: now - chrono::Duration::seconds(90),
            closed_at: None,
            ack: Some(Ack { by: "Priya".into(), at: now }),
        };
        let open = [alert(1, 11, What::Fan, 742., 900.), alert(2, 9, What::Temp, 27.4, 27.)];
        let units = Engine::new(vec![], 1, now).units();
        let history: Vec<_> = (0..180).map(|i| (now - chrono::Duration::seconds(1800 - i * 10), [18., 4., 1190.])).collect();
        let text = facts(&open[0], &units, &open, &[(11, history)], now);
        assert!(text.starts_with("Alert: Cooling B2 fan is slow. 742 rpm, limit 900 rpm. It is a warning alert."), "{text}");
        assert!(text.contains("- Rack B-03 is too hot. 27.4 °C, limit 27 °C. Opened 1.5 minutes ago."));
        assert!(text.contains("30.0 minutes | 18 | 4 | 1190") && text.contains("10 seconds | 18 | 4 | 1190") && text.contains("now | "));
        assert!(!text.contains("Priya"));
        assert!(text.lines().count() < 45);
    }

    #[test]
    fn empty_and_endless_texts_are_refused() {
        let text = Text {
            changed: "a".into(),
            causes: vec!["b".into(), " ".into(), "c".into(), "d".into()],
            check_first: "e".into(),
            plain_cause: "f".into(),
        };
        assert_eq!(checked(text.clone()).unwrap().causes, ["b", "c"]);
        assert!(checked(Text { causes: vec![], ..text.clone() }).is_none());
        assert!(checked(Text { check_first: " ".into(), ..text.clone() }).is_none());
        assert!(checked(Text { changed: "x".repeat(LONGEST + 1), ..text }).is_none());
    }
}
