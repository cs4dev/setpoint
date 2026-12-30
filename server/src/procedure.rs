//! The procedure for a slow cooling fan. Claude drafts the steps from three sample documents. The checks here, a
//! person's approval and the current drawing decide whether a technician sees them (SPEC AC-79 to AC-93).

use crate::{
    App, Live,
    engine::{self, Alert, What},
    in_time, store, suggest,
};
use anthropic::types::beta::messages::{BetaEffortLevel, BetaMessageParam, BetaOutputConfig, MessageCreateParams};
use chrono::{DateTime, Utc};
use rocket::tokio::{self, time::timeout};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::{fmt::Write, ops::Range, time::Duration};

const TIME_LIMIT: Duration = Duration::from_secs(45);
const MOST_STEPS: usize = 14;
pub const LONGEST_STEP: usize = 300;

struct Section {
    key: &'static str,
    document: &'static str,
    name: &'static str,
    text: &'static str,
    /// Every procedure must have a step for it.
    always: bool,
}

const RULE: &str = "Safety rule SR-03";
const MANUAL: &str = "Fan manual FM-12";
const DRAWING: &str = "Cooling drawing CD-02";

/// The sample documents. The drawing is not here, because its content depends on the revision.
const SECTIONS: [Section; 8] = [
    Section {
        key: "SR-03/2",
        document: RULE,
        name: "section 2",
        text: "Do not stop a cooling unit unless the other cooling unit in its lane is running normally and the control room agrees.",
        always: true,
    },
    Section {
        key: "SR-03/5",
        document: RULE,
        name: "section 5",
        text: "Lock and tag every switch you turn off. Test for power before you touch the equipment.",
        always: true,
    },
    Section {
        key: "SR-03/6",
        document: RULE,
        name: "section 6",
        text: "Before you restore power, check that nobody is working on the equipment. Then remove your own lock and tag, and nobody else's.",
        always: true,
    },
    Section {
        key: "FM-12/4.2",
        document: MANUAL,
        name: "section 4.2",
        text: "Slow running is most often a poor power connection. With the power off, inspect the motor terminals for loose or burnt wires.",
        always: false,
    },
    Section {
        key: "FM-12/4.3",
        document: MANUAL,
        name: "section 4.3",
        text: "A blocked filter loads the motor. Replace the filter when light no longer passes through it.",
        always: false,
    },
    Section {
        key: "FM-12/4.4",
        document: MANUAL,
        name: "section 4.4",
        text: "If the connection and the filter are good, replace the speed control. This needs a trained fan technician.",
        always: false,
    },
    Section {
        key: "FM-12/4.6",
        document: MANUAL,
        name: "section 4.6",
        text: "After work, restore power and watch the fan until it runs at its normal speed again.",
        always: false,
    },
    Section {
        key: "FM-12/7.1",
        document: MANUAL,
        name: "section 7.1",
        text: "Wipe the outside of the housing twice a year with a dry cloth.",
        always: false,
    },
];
const DRAWING_KEY: &str = "CD-02";

/// The current revision of the cooling drawing.
#[derive(Clone, Debug)]
pub struct Drawing {
    /// 1 is revision B, the one the site starts with.
    pub revision: i32,
    pub issued: Option<(String, DateTime<Utc>)>,
}

/// "B" for 1, "C" for 2 … "Z", "AA".
pub fn letter(revision: i32) -> String {
    let (mut n, mut out) = (revision.max(0) as u32 + 1, String::new());
    while n > 0 {
        out.insert(0, char::from(b'A' + ((n - 1) % 26) as u8));
        n = (n - 1) / 26;
    }
    out
}

/// Panel and switch that feed the fan. Two revisions in a row never agree, so a new drawing always matters.
fn feed(unit: usize, revision: i32) -> (u32, u32) {
    let (lane, right) = ((unit / 6) as u32, u32::from(!unit.is_multiple_of(6)));
    if revision % 2 == 1 { (1 + right, lane * 2 + 4) } else { (3 + right, lane + 1) }
}

/// The other cooling unit in the lane.
fn partner(unit: usize) -> usize {
    unit / 6 * 6 + if unit.is_multiple_of(6) { 5 } else { 0 }
}

pub fn has_procedure(alert: &Alert) -> bool {
    alert.what == What::Fan && engine::is_cooling(alert.unit)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Signed {
    pub by: String,
    pub at: DateTime<Utc>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Step {
    pub text: String,
    source: Option<String>,
    pub removed: bool,
    pub changed_by: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Version {
    by: String,
    at: DateTime<Utc>,
    withdrawn_at: Option<DateTime<Utc>>,
    /// Steps that were done when a newer version replaced it.
    done: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Procedure {
    unit: usize,
    /// Goes up with every change. A person's action counts only for the text on their screen.
    pub edit: u32,
    pub steps: Vec<Step>,
    written_at: DateTime<Utc>,
    /// The revision that the approved steps follow.
    drawing: i32,
    versions: Vec<Version>,
    pub done: Vec<Signed>,
    rejected: Option<Signed>,
}

#[derive(Clone, Copy, PartialEq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Draft,
    Rejected,
    Approved,
    Review,
}

#[derive(PartialEq, Clone, Copy)]
enum Names {
    Panel,
    Switch,
    Cooling,
}

/// Where a text names a panel ("P2"), a switch ("switch 6") or a cooling unit ("Cooling B1"), and the name itself.
fn named(text: &str) -> Vec<(Names, Range<usize>, &str)> {
    let mut words: Vec<Range<usize>> = vec![];
    for (i, c) in text.char_indices().filter(|(_, c)| c.is_alphanumeric()) {
        match words.last_mut() {
            Some(w) if w.end == i => w.end = i + c.len_utf8(),
            _ => words.push(i..i + c.len_utf8()),
        }
    }
    let number = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let mut found = vec![];
    let mut before = String::new();
    for w in words {
        let word = &text[w.clone()];
        if word.strip_prefix(['P', 'p']).is_some_and(number) || (before == "panel" && number(word)) {
            found.push((Names::Panel, w, word));
        } else if before == "switch" && number(word) {
            found.push((Names::Switch, w, word));
        } else if before == "cooling" && word.len() == 2 && word.ends_with(['1', '2']) {
            found.push((Names::Cooling, w, word));
        }
        // "switch number 6" and "switch no. 6"
        if !matches!(word.to_lowercase().as_str(), "number" | "no") {
            before = word.to_lowercase();
        }
    }
    found
}

/// The same step for another revision of the drawing.
fn moved(text: &str, unit: usize, to: i32) -> String {
    let (panel, switch) = feed(unit, to);
    let mut out = text.to_owned();
    for (what, at, _) in named(text).into_iter().rev() {
        match what {
            Names::Panel => out.replace_range(at, &format!("P{panel}")),
            Names::Switch => out.replace_range(at, &switch.to_string()),
            Names::Cooling => {}
        }
    }
    out
}

fn problem(step: &Step, unit: usize, revision: i32) -> Option<String> {
    let known = step.source.as_deref().is_some_and(|key| key == DRAWING_KEY || SECTIONS.iter().any(|s| s.key == key));
    if !known {
        return Some("No document supports this step".into());
    }
    let (panel, switch) = feed(unit, revision);
    let lane = [engine::unit_name(unit), engine::unit_name(partner(unit))];
    for (what, _, word) in named(&step.text) {
        let right = match what {
            Names::Panel => word.eq_ignore_ascii_case(&format!("P{panel}")),
            Names::Switch => word == switch.to_string(),
            Names::Cooling => lane.iter().any(|name| name.ends_with(&word.to_uppercase())),
        };
        if !right && what == Names::Cooling {
            return Some(format!("Cooling {word} is in another lane"));
        }
        if !right {
            return Some(format!("The drawing says panel P{panel}, switch {switch}"));
        }
    }
    None
}

impl Procedure {
    fn new(unit: usize, edit: u32, steps: Vec<Step>, drawing: i32) -> Procedure {
        Procedure { unit, edit, steps, written_at: Utc::now(), drawing, versions: vec![], done: vec![], rejected: None }
    }

    pub fn state(&self, drawing: &Drawing) -> State {
        match (&self.rejected, self.versions.is_empty()) {
            (Some(_), _) => State::Rejected,
            (None, true) => State::Draft,
            (None, false) if self.drawing == drawing.revision => State::Approved,
            (None, false) => State::Review,
        }
    }

    fn kept(&self) -> impl Iterator<Item = &Step> {
        self.steps.iter().filter(|s| !s.removed)
    }

    /// Safety rules with a step missing. One rule can take two steps, such as "lock and tag" and "test for power", so
    /// the step that stays does not make up for the one that was removed.
    fn gaps(&self) -> Vec<String> {
        let whole = |key| {
            let mut from = self.steps.iter().filter(|step| step.source.as_deref() == Some(key)).peekable();
            from.peek().is_some() && from.all(|step| !step.removed)
        };
        let missing = SECTIONS.iter().filter(|s| s.always && !whole(s.key));
        missing.map(|s| format!("{}, {}", s.document, s.name)).collect()
    }

    /// Approves the draft, or the steps moved to a new drawing. Returns None when the steps may not be approved.
    pub fn approve(&self, by: &str, drawing: &Drawing, at: DateTime<Utc>) -> Option<Procedure> {
        let mut next = self.clone();
        match self.state(drawing) {
            State::Draft => {}
            State::Review => {
                for step in &mut next.steps {
                    step.text = moved(&step.text, self.unit, drawing.revision);
                }
                if let Some(last) = next.versions.last_mut() {
                    last.withdrawn_at = drawing.issued.as_ref().map(|(_, at)| *at);
                    last.done = self.done.len();
                }
            }
            State::Rejected | State::Approved => return None,
        }
        if !next.gaps().is_empty() || next.kept().any(|s| problem(s, self.unit, drawing.revision).is_some()) {
            return None;
        }
        next.versions.push(Version { by: by.to_owned(), at, withdrawn_at: None, done: 0 });
        next.drawing = drawing.revision;
        next.done.clear();
        next.edit += 1;
        Some(next)
    }

    pub fn reject(&self, by: &str, at: DateTime<Utc>) -> Procedure {
        Procedure { rejected: Some(Signed { by: by.to_owned(), at }), edit: self.edit + 1, ..self.clone() }
    }

    /// Ticks off the next step, or takes back the last tick. None when there is nothing to tick.
    pub fn tick(&self, by: &str, undo: bool, at: DateTime<Utc>) -> Option<Procedure> {
        let mut next = self.clone();
        if undo {
            next.done.pop()?;
        } else if self.done.len() < self.kept().count() {
            next.done.push(Signed { by: by.to_owned(), at });
        } else {
            return None;
        }
        next.edit += 1;
        Some(next)
    }

    /// Everything a screen shows.
    pub fn view(&self, drawing: &Drawing) -> View {
        let state = self.state(drawing);
        // Approved steps keep the revision they were approved for. A draft is always checked against the current one.
        let follows = if self.versions.is_empty() { drawing.revision } else { self.drawing };
        let steps = self.steps.iter().map(|s| {
            let section = SECTIONS.iter().find(|x| Some(x.key) == s.source.as_deref());
            let source = match section {
                Some(x) => Some(Source { label: format!("{}, {}", x.document, x.name), text: Some(x.text) }),
                None if s.source.as_deref() == Some(DRAWING_KEY) => {
                    Some(Source { label: format!("{DRAWING}, revision {}", letter(follows)), text: None })
                }
                None => None,
            };
            let next = moved(&s.text, self.unit, drawing.revision);
            StepView {
                source,
                problem: if s.removed { None } else { problem(s, self.unit, follows) },
                next: (state == State::Review && next != s.text).then_some(next),
                text: s.text.clone(),
                removed: s.removed,
                changed_by: s.changed_by.clone(),
            }
        });
        let fed = |revision| {
            let (panel, switch) = feed(self.unit, revision);
            Fed { revision: letter(revision), panel, switch }
        };
        View {
            state,
            edit: self.edit,
            written_at: self.written_at,
            steps: steps.collect(),
            gaps: self.gaps(),
            stops: [format!("{} slows down or stops.", engine::unit_name(partner(self.unit))), "A panel or switch does not match the step.".into()],
            follows: fed(follows),
            current: fed(drawing.revision),
            drawing_changed: drawing.issued.clone().map(|(by, at)| Signed { by, at }),
            documents: [RULE, MANUAL, DRAWING],
            versions: self.versions.clone(),
            done: self.done.clone(),
            rejected: self.rejected.clone(),
        }
    }
}

#[derive(Serialize)]
struct Source {
    label: String,
    /// None for the drawing.
    text: Option<&'static str>,
}

#[derive(Serialize)]
struct StepView {
    text: String,
    /// The text after the change of the drawing, when that differs.
    next: Option<String>,
    source: Option<Source>,
    problem: Option<String>,
    removed: bool,
    changed_by: Option<String>,
}

#[derive(Serialize)]
struct Fed {
    revision: String,
    panel: u32,
    switch: u32,
}

#[derive(Serialize)]
pub struct View {
    state: State,
    edit: u32,
    written_at: DateTime<Utc>,
    steps: Vec<StepView>,
    gaps: Vec<String>,
    stops: [String; 2],
    follows: Fed,
    current: Fed,
    drawing_changed: Option<Signed>,
    documents: [&'static str; 3],
    versions: Vec<Version>,
    done: Vec<Signed>,
    rejected: Option<Signed>,
}

// The comments on the fields go to the model.
#[derive(Debug, Deserialize, JsonSchema)]
struct Draft {
    /// The steps in the order they are done.
    steps: Vec<DraftStep>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct DraftStep {
    /// One action, in one or two short sentences that start with a verb.
    text: String,
    /// The reference in square brackets of the one section this step comes from, without the brackets. "none" when no section supports it.
    source: String,
}

const TASK: &str = "\
You write maintenance procedures for a data center. An engineer checks every step before a technician sees it.

Write the steps to find and fix the cause of one slow cooling fan, using only the documents you get.

- Every step comes from one section. Give its reference. Never add a value, tool, part or action that no section gives. Where a section only says to inspect, the step only inspects: do not add a repair.
- Cover sections 2, 5 and 6 of the safety rule, each in a step of its own, at the point in the work where it applies.
- Name the panel and switch exactly as the drawing does, in the step that switches the fan off.
- Leave out sections that do not help with this problem.
- One action per step, 6 to 9 steps. The last step is watching the fan until it runs at its normal speed and the alert closes. Give no speed in it.
- Write for a technician who reads it on a phone while working: short, plain sentences, no jargon.";

/// What the model is told: the alert and the documents, never a person's name (AC-92).
fn facts(alert: &Alert, revision: i32) -> String {
    let (panel, switch) = feed(alert.unit, revision);
    let unit = engine::unit_name(alert.unit);
    let mut out = format!(
        "Alert: {}. {}.\nThe unit is {unit}. The other cooling unit in its lane is {}.\n\nDocuments:\n",
        alert.title(),
        alert.detail(),
        engine::unit_name(partner(alert.unit))
    );
    for s in &SECTIONS {
        let _ = writeln!(out, "[{}] {}, {}: {}", s.key, s.document, s.name, s.text);
    }
    let _ = writeln!(out, "[{DRAWING_KEY}] {DRAWING}, revision {}: The {unit} fan is fed from panel P{panel}, switch {switch}.", letter(revision));
    out
}

/// Refuses drafts that are empty or endless. Sources are checked later, so that an engineer sees what is wrong.
fn steps(draft: Draft) -> Option<Vec<Step>> {
    let fits = |s: &DraftStep| !s.text.trim().is_empty() && s.text.chars().count() <= LONGEST_STEP;
    if draft.steps.is_empty() || draft.steps.len() > MOST_STEPS || !draft.steps.iter().all(fits) {
        return None;
    }
    let step = |s: DraftStep| {
        let key = s.source.trim().trim_matches(['[', ']']).to_owned();
        let known = key == DRAWING_KEY || SECTIONS.iter().any(|x| x.key == key);
        Step { text: s.text.trim().to_owned(), source: known.then_some(key), removed: false, changed_by: None }
    };
    Some(draft.steps.into_iter().map(step).collect())
}

/// Starts a draft. False when this hour's limit is used up.
pub fn start(app: &App, live: &mut Live, alert: &Alert, edit: u32) -> bool {
    if !suggest::may_ask(live) {
        return false;
    }
    live.drafts.insert(alert.id, suggest::Progress::Writing);
    let (app, alert, revision) = (app.clone(), alert.clone(), live.drawing.revision);
    tokio::spawn(async move {
        let result = timeout(TIME_LIMIT, write(&app, &alert, revision)).await.unwrap_or_else(|_| Err("no answer in time".into()));
        let mut live = app.live.lock().await;
        let stored = match result {
            Ok(steps) => {
                let procedure = Procedure::new(alert.unit, edit, steps, revision);
                in_time(store::save_procedure(&app.db, alert.id, &procedure)).await.map(|()| procedure).map_err(|e| e.to_string())
            }
            Err(e) => Err(e),
        };
        match stored {
            Ok(procedure) => {
                live.drafts.remove(&alert.id);
                live.procedures.insert(alert.id, procedure);
            }
            Err(e) => {
                log::error!("procedures: nothing written for alert {}: {e}", alert.id);
                live.drafts.insert(alert.id, suggest::Progress::Failed);
            }
        }
        app.publish(&live);
    });
    true
}

async fn write(app: &App, alert: &Alert, revision: i32) -> Result<Vec<Step>, String> {
    let ai = app.ai.as_ref().ok_or("there is no AI key")?;
    let _turn = app.ai_turns.acquire().await.map_err(|e| e.to_string())?;
    let params = MessageCreateParams::new(suggest::MODEL, [BetaMessageParam::user(facts(alert, revision))], 8000)
        .system(TASK)
        .output_config(BetaOutputConfig::new().effort(BetaEffortLevel::Medium));
    let reply = ai.beta().messages().parse::<Draft>(params).await.map_err(|e| e.to_string())?;
    log::info!("procedures: alert {} used {} tokens in, {} out", alert.id, reply.message.usage.input_tokens, reply.message.usage.output_tokens);
    steps(reply.parsed_output.map_err(|e| e.to_string())?).ok_or_else(|| "the draft was empty or too long".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const B2: usize = 11;

    fn drawing(revision: i32) -> Drawing {
        Drawing { revision, issued: (revision > 1).then(|| ("Priya".into(), Utc::now())) }
    }

    fn step(text: &str, source: &str) -> DraftStep {
        DraftStep { text: text.into(), source: source.into() }
    }

    fn draft() -> Procedure {
        let written = steps(Draft {
            steps: vec![
                step("Ask the control room to confirm that Cooling B1 runs normally.", "SR-03/2"),
                step("Switch off the fan at panel P2, switch 6.", "[CD-02]"),
                step("Lock and tag switch 6. Test for power.", "SR-03/5"),
                step("Tighten the terminals to 4 Nm.", "none"),
                step("Remove your lock and tag, then switch on switch no. 6.", "SR-03/6"),
            ],
        });
        Procedure::new(B2, 1, written.unwrap(), 1)
    }

    fn approved() -> Procedure {
        let mut p = draft();
        p.steps[3].removed = true;
        p.approve("Priya", &drawing(1), Utc::now()).unwrap()
    }

    #[test]
    fn a_step_needs_a_real_source_and_the_right_switch() {
        let mut p = draft();
        assert!(p.approve("Priya", &drawing(1), Utc::now()).is_none());
        let of = |p: &Procedure| p.view(&drawing(1)).steps.into_iter().map(|s| s.problem).collect::<Vec<_>>();
        assert_eq!(of(&p), [None, None, None, Some("No document supports this step".into()), None]);
        p.steps[3].removed = true;
        assert!(p.approve("Priya", &drawing(1), Utc::now()).is_some());
        for (text, says) in [
            ("Switch off at panel P4, switch 6.", "The drawing says panel P2, switch 6"),
            ("Switch off at panel P2, switch 16.", "The drawing says panel P2, switch 6"),
            ("Switch off at panel 4.", "The drawing says panel P2, switch 6"),
            ("Ask about Cooling A1.", "Cooling A1 is in another lane"),
        ] {
            p.steps[1].text = text.into();
            assert_eq!(of(&p)[1].as_deref(), Some(says), "{text}");
            assert!(p.approve("Priya", &drawing(1), Utc::now()).is_none(), "{text}");
        }
        // A drawing that changes while the draft is read counts too.
        assert!(draft().view(&drawing(2)).steps[1].problem.is_some());
    }

    #[test]
    fn the_safety_rules_cannot_be_left_out() {
        let mut p = draft();
        p.steps[3].removed = true;
        p.steps[2].removed = true;
        assert_eq!(p.view(&drawing(1)).gaps, ["Safety rule SR-03, section 5"]);
        assert!(p.approve("Priya", &drawing(1), Utc::now()).is_none());
        // Another step from the same rule is not enough.
        p.steps.push(Step { text: "Test for power.".into(), removed: false, ..p.steps[2].clone() });
        assert_eq!(p.gaps(), ["Safety rule SR-03, section 5"]);
        p.steps[2].removed = false;
        assert!(p.approve("Priya", &drawing(1), Utc::now()).is_some());
        p.steps.retain(|s| s.source.as_deref() != Some("SR-03/2"));
        assert_eq!(p.gaps(), ["Safety rule SR-03, section 2"]);
    }

    #[test]
    fn a_new_drawing_withdraws_the_steps_and_moves_them() {
        let now = Utc::now();
        let p = approved().tick("Marcus", false, now).unwrap();
        assert_eq!((p.state(&drawing(1)), p.state(&drawing(2))), (State::Approved, State::Review));
        let view = p.view(&drawing(2));
        assert_eq!(view.steps[1].next.as_deref(), Some("Switch off the fan at panel P4, switch 2."));
        assert_eq!((view.steps[0].next.as_deref(), view.follows.revision.as_str(), view.current.revision.as_str()), (None, "B", "C"));
        let second = p.approve("Priya", &drawing(2), now).unwrap();
        assert_eq!(second.steps[4].text, "Remove your lock and tag, then switch on switch no. 2.");
        assert_eq!((second.versions.len(), second.versions[0].done, second.done.len()), (2, 1, 0));
        assert!(second.versions[0].withdrawn_at.is_some());
        assert_eq!(second.state(&drawing(2)), State::Approved);
        assert!(second.approve("Priya", &drawing(2), now).is_none());
    }

    #[test]
    fn steps_are_ticked_in_order_and_only_to_the_end() {
        let mut p = approved();
        assert!(p.tick("Marcus", true, Utc::now()).is_none());
        for _ in 0..4 {
            p = p.tick("Marcus", false, Utc::now()).unwrap();
        }
        assert!(p.tick("Marcus", false, Utc::now()).is_none());
        assert_eq!(p.tick("Marcus", true, Utc::now()).unwrap().done.len(), 3);
    }

    #[test]
    fn a_rejected_draft_cannot_be_approved() {
        let p = approved().reject("Priya", Utc::now());
        assert_eq!(p.state(&drawing(1)), State::Rejected);
        assert!(p.approve("Priya", &drawing(1), Utc::now()).is_none());
    }

    #[test]
    fn every_drawing_moves_every_fan() {
        for unit in (0..engine::UNITS).filter(|&u| engine::is_cooling(u)) {
            for revision in 1..5 {
                let (a, b) = (feed(unit, revision), feed(unit, revision + 1));
                assert!(a.0 != b.0 && a.1 != b.1);
            }
        }
        assert_eq!([letter(1), letter(2), letter(25), letter(26)], ["B", "C", "Z", "AA"]);
        assert_eq!((feed(B2, 1), feed(B2, 2)), ((2, 6), (4, 2)));
    }

    #[test]
    fn the_model_gets_the_documents_and_never_a_name() {
        let now = Utc::now();
        let ack = Some(engine::Ack { by: "Priya".into(), at: now });
        let alert = Alert { id: 1, unit: B2, what: What::Fan, severity: 1, value: 742., limit: 900., opened_at: now, closed_at: None, ack };
        let text = facts(&alert, 2);
        assert!(text.contains("Cooling B2 fan is slow. 742 rpm, limit 900 rpm.") && text.contains("other cooling unit in its lane is Cooling B1"));
        assert!(text.contains("[CD-02] Cooling drawing CD-02, revision C: The Cooling B2 fan is fed from panel P4, switch 2."));
        assert!(!text.contains("Priya"));
        assert!(steps(Draft { steps: vec![] }).is_none());
    }
}
