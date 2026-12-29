//! The simulated floor and the alert rules (SPEC sections 3 and 4). No I/O, so every rule here is unit-tested.
//! The heat model is the one from the approved mockup.
//!
//! Alerts and logs carry real clock times. Playback speed only makes the physics run faster.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};

pub const UNITS: usize = 24;
const LANE: usize = 6;
/// A unit counts as "No data" after this long without a reading.
const NO_DATA_AFTER: f64 = 30.0;
const LOG_KEPT: usize = 200;
pub const SPEEDS: [u32; 3] = [1, 10, 30];

/// Temperature °C, power draw kW, fan speed rpm.
pub type Readings = [f64; 3];

/// Warning and critical, for temperature, power draw and fan speed.
pub type Limits = [[f64; 2]; 3];

/// Usual readings, in the order the units stand on the floor.
const USUAL: [Readings; UNITS] = [
    [18.2, 4.1, 1180.],
    [23.4, 6.2, 2410.],
    [24.1, 7.3, 2520.],
    [23.8, 5.9, 2380.],
    [23.1, 6.0, 2360.],
    [18.0, 4.0, 1165.],
    [18.4, 4.3, 1210.],
    [24.6, 6.4, 2490.],
    [25.3, 6.1, 2530.],
    [24.4, 6.8, 2550.],
    [24.9, 5.7, 2500.],
    [18.3, 4.2, 1190.],
    [18.1, 4.2, 1195.],
    [23.9, 6.1, 2440.],
    [24.7, 6.6, 2505.],
    [24.2, 6.3, 2470.],
    [23.6, 5.8, 2400.],
    [18.2, 4.1, 1175.],
    [18.5, 4.4, 1220.],
    [25.0, 6.9, 2560.],
    [24.4, 6.5, 2495.],
    [23.7, 6.0, 2415.],
    [24.0, 5.9, 2430.],
    [18.3, 4.3, 1205.],
];

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum What {
    Temp,
    Power,
    Fan,
}

impl What {
    pub const ALL: [What; 3] = [What::Temp, What::Power, What::Fan];

    pub fn as_str(self) -> &'static str {
        match self {
            What::Temp => "temp",
            What::Power => "power",
            What::Fan => "fan",
        }
    }

    pub fn parse(s: &str) -> Option<What> {
        What::ALL.into_iter().find(|w| w.as_str() == s)
    }

    fn unit_sign(self) -> &'static str {
        match self {
            What::Temp => "°C",
            What::Power => "kW",
            What::Fan => "rpm",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Fault {
    Fan,
    Heat,
    Power,
    Silent,
}

impl Fault {
    fn label(self) -> &'static str {
        match self {
            Fault::Fan => "fan slows down",
            Fault::Heat => "overheating",
            Fault::Power => "power spike",
            Fault::Silent => "stops reporting",
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Ack {
    pub by: String,
    pub at: DateTime<Utc>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Alert {
    pub id: i64,
    pub unit: usize,
    pub what: What,
    /// 1 warning, 2 critical.
    pub severity: u8,
    pub value: f64,
    /// The limit that was crossed, at the current severity.
    pub limit: f64,
    pub opened_at: DateTime<Utc>,
    pub closed_at: Option<DateTime<Utc>>,
    pub ack: Option<Ack>,
}

impl Alert {
    pub fn title(&self) -> String {
        let problem = match self.what {
            What::Temp => "is too hot",
            What::Power => "draws too much power",
            What::Fan => "fan is slow",
        };
        format!("{} {}", unit_name(self.unit), problem)
    }

    /// "32.1 °C, limit 32 °C"
    pub fn detail(&self) -> String {
        format!("{}, limit {} {}", show(self.what, self.value), self.limit, self.what.unit_sign())
    }
}

/// What a step changed. `notify` is set when phones should be told.
#[derive(Debug)]
pub struct Change {
    pub alert: Alert,
    pub notify: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct RunningFault {
    pub unit: usize,
    pub fault: Fault,
    pub on: bool,
    pub since: DateTime<Utc>,
}

#[derive(Clone, Debug, Serialize)]
pub struct LogLine {
    pub at: DateTime<Utc>,
    pub text: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Simulation {
    pub started_by: String,
    pub started_at: DateTime<Utc>,
    /// Simulated seconds since the start.
    pub elapsed: f64,
    pub speed: u32,
    pub paused: bool,
    /// Every fault has stopped and every alert has closed.
    pub over: bool,
    pub faults: Vec<RunningFault>,
    pub log: VecDeque<LogLine>,
}

#[derive(Clone, Debug, Serialize)]
pub struct UnitNow {
    pub name: String,
    /// "critical", "warning", "normal" or "none" (no data).
    pub status: &'static str,
    pub readings: Option<Readings>,
    /// 0 within limits, 1 warning, 2 critical, for each reading.
    pub over: [u8; 3],
    pub limits: Limits,
    /// Its limits are no longer the original ones.
    pub own_limits: bool,
    pub last_seen: DateTime<Utc>,
    /// Its temperature with nothing wrong, °C. The 3D floor glows by how far a simulation is above it.
    pub usual_temp: f64,
}

pub struct Engine {
    pub simulation: Option<Simulation>,
    pub open: Vec<Alert>,
    pub limits: [Limits; UNITS],
    next_id: i64,
    /// How far each fan fault has progressed, 0 to 1.
    ramp: [f64; UNITS],
    /// Heat from "overheating" faults, °C.
    heat: [f64; UNITS],
    /// Heat from everything else, °C.
    rise: [f64; UNITS],
    helped: [bool; UNITS],
    quiet_for: [f64; UNITS],
    last: [Readings; UNITS],
    last_seen: [DateTime<Utc>; UNITS],
}

pub fn is_cooling(unit: usize) -> bool {
    matches!(unit % LANE, 0 | 5)
}

fn lane_letter(unit: usize) -> char {
    ['A', 'B', 'C', 'D'][unit / LANE]
}

pub fn unit_name(unit: usize) -> String {
    match unit % LANE {
        0 => format!("Cooling {}1", lane_letter(unit)),
        5 => format!("Cooling {}2", lane_letter(unit)),
        n => format!("Rack {}-0{}", lane_letter(unit), n),
    }
}

/// "Lane B, position 3" or "Lane B, right end of the row".
pub fn place(unit: usize) -> String {
    let lane = lane_letter(unit);
    match unit % LANE {
        0 => format!("Lane {lane}, left end of the row"),
        5 => format!("Lane {lane}, right end of the row"),
        n => format!("Lane {lane}, position {n}"),
    }
}

/// The table in SPEC section 3.
pub fn original_limits(unit: usize) -> Limits {
    let fan = if is_cooling(unit) { [900., 600.] } else { [1500., 1000.] };
    [[27., 32.], [8., 9.5], fan]
}

fn round(what: What, v: f64) -> f64 {
    if what == What::Fan { v.round() } else { (v * 10.).round() / 10. }
}

fn show(what: What, v: f64) -> String {
    match what {
        What::Fan => format!("{v:.0} rpm"),
        _ => format!("{v:.1} {}", what.unit_sign()),
    }
}

/// Compares the rounded value that people see. A reading equal to a limit is within it.
fn severity(what: What, value: f64, [warning, critical]: [f64; 2]) -> u8 {
    let past = |limit: f64| if what == What::Fan { value < limit } else { value > limit };
    if past(critical) {
        2
    } else if past(warning) {
        1
    } else {
        0
    }
}

impl Engine {
    /// `open` are the alerts that were still open when the server last stopped.
    pub fn new(open: Vec<Alert>, next_id: i64, now: DateTime<Utc>) -> Engine {
        Engine {
            simulation: None,
            open,
            limits: std::array::from_fn(original_limits),
            next_id,
            ramp: [0.; UNITS],
            heat: [0.; UNITS],
            rise: [0.; UNITS],
            helped: [false; UNITS],
            quiet_for: [0.; UNITS],
            last: USUAL,
            last_seen: [now; UNITS],
        }
    }

    fn has(&self, unit: usize, fault: Fault) -> bool {
        self.simulation.iter().flat_map(|s| &s.faults).any(|f| f.unit == unit && f.on && f.fault == fault)
    }

    fn note(&mut self, now: DateTime<Utc>, text: String) {
        if let Some(sim) = &mut self.simulation {
            sim.log.push_front(LogLine { at: now, text });
            sim.log.truncate(LOG_KEPT);
        }
    }

    /// Starts an incident, or adds to the one that is running.
    pub fn start_fault(&mut self, units: &[usize], fault: Fault, by: &str, now: DateTime<Utc>) {
        if self.simulation.as_ref().is_none_or(|s| s.over) {
            self.reset_physics();
            self.simulation = Some(Simulation {
                started_by: by.to_owned(),
                started_at: now,
                elapsed: 0.,
                speed: 10,
                paused: false,
                over: false,
                faults: vec![],
                log: VecDeque::new(),
            });
        }
        for &unit in units {
            if let Some(sim) = &mut self.simulation {
                sim.faults.retain(|f| f.unit != unit);
                sim.faults.push(RunningFault { unit, fault, on: true, since: now });
            }
            self.note(now, format!("{}: {}. Fault started by {by}.", unit_name(unit), fault.label()));
        }
    }

    /// Stops the fault on one unit, or every fault. Readings then recover gradually.
    pub fn stop_faults(&mut self, unit: Option<usize>, by: &str, now: DateTime<Utc>) {
        let mut stopped = vec![];
        for f in self.simulation.iter_mut().flat_map(|s| &mut s.faults) {
            if f.on && unit.is_none_or(|u| u == f.unit) {
                f.on = false;
                stopped.push(format!("{}: {}. Fault stopped by {by}.", unit_name(f.unit), f.fault.label()));
            }
        }
        for text in stopped {
            self.note(now, text);
        }
    }

    /// Ends the incident at once: every unit goes back to its usual readings.
    pub fn end(&mut self) {
        self.simulation = None;
        self.reset_physics();
    }

    fn reset_physics(&mut self) {
        self.ramp = [0.; UNITS];
        self.heat = [0.; UNITS];
        self.rise = [0.; UNITS];
        self.helped = [false; UNITS];
        self.quiet_for = [0.; UNITS];
    }

    /// Replaces an open alert with the copy that carries its acknowledgement.
    pub fn acknowledged(&mut self, alert: Alert) {
        let text = format!("{}: acknowledged by {}.", alert.title(), alert.ack.as_ref().map_or("", |a| &a.by));
        self.note(alert.ack.as_ref().map_or(alert.opened_at, |a| a.at), text);
        if let Some(open) = self.open.iter_mut().find(|a| a.id == alert.id) {
            *open = alert;
        }
    }

    /// The limits the units would have after an edit, where None keeps a unit's own value. Changes nothing.
    /// When any unit would end up with limits that make no sense, it says what is wrong, by field: "temp1" is
    /// the critical temperature.
    pub fn edited_limits(&self, units: &[usize], edit: &[[Option<f64>; 2]; 3]) -> Result<Vec<Limits>, BTreeMap<String, String>> {
        let mut wrong = BTreeMap::new();
        for what in What::ALL {
            for (level, value) in edit[what as usize].iter().enumerate() {
                if value.is_some_and(|v| !v.is_finite() || v < 0.) {
                    wrong.insert(format!("{}{level}", what.as_str()), "Enter a number of 0 or more.".to_owned());
                }
            }
        }
        if !wrong.is_empty() {
            return Err(wrong);
        }
        let mut edited = vec![];
        for &unit in units {
            let mut limits = self.limits[unit];
            for what in What::ALL {
                let pair = &mut limits[what as usize];
                for (now, new) in pair.iter_mut().zip(edit[what as usize]) {
                    *now = new.unwrap_or(*now);
                }
                let [warning, critical] = *pair;
                let (fine, order) = if what == What::Fan { (critical < warning, "lower") } else { (critical > warning, "higher") };
                if !fine {
                    let on = if units.len() > 1 { format!(" on {}", unit_name(unit)) } else { String::new() };
                    let text = format!("Critical must be {order} than the warning limit, {warning} {}{on}.", what.unit_sign());
                    wrong.entry(format!("{}1", what.as_str())).or_insert(text);
                }
            }
            edited.push(limits);
        }
        if wrong.is_empty() { Ok(edited) } else { Err(wrong) }
    }

    /// Advances one real second and returns the alerts that opened, changed severity or closed.
    pub fn tick(&mut self, now: DateTime<Utc>) -> Vec<Change> {
        let steps = match &self.simulation {
            Some(s) if !s.paused => s.speed,
            _ => 0,
        };
        let mut changes = vec![];
        for _ in 0..steps {
            self.step(1.0, now);
            self.read(now, &mut changes);
        }
        if steps == 0 {
            // A pause holds the physics, but a silent unit's last reading still gets older.
            self.stay_quiet(1.0, now);
            self.read(now, &mut changes);
        }
        changes
    }

    /// Cold air a cooling unit has lost: positive when its own fan slows, negative when it speeds up for its partner.
    fn lost(&self, unit: usize) -> f64 {
        let mate = unit / LANE * LANE + if unit.is_multiple_of(LANE) { 5 } else { 0 };
        self.ramp[unit] * 0.5 - self.ramp[mate] * 0.25 * (1. - self.ramp[unit])
    }

    fn stay_quiet(&mut self, dt: f64, now: DateTime<Utc>) {
        for i in 0..UNITS {
            let before = self.quiet_for[i];
            self.quiet_for[i] = if self.has(i, Fault::Silent) { before + dt } else { 0. };
            if before < NO_DATA_AFTER && self.quiet_for[i] >= NO_DATA_AFTER {
                self.note(now, format!("{} stopped reporting. Its condition is unknown.", unit_name(i)));
            }
        }
    }

    fn step(&mut self, dt: f64, now: DateTime<Utc>) {
        self.stay_quiet(dt, now);
        if let Some(sim) = &mut self.simulation {
            sim.elapsed += dt;
        }
        let ease = 1. - (-dt / 150.).exp();
        let mut own = [0.; UNITS];
        for i in 0..UNITS {
            self.ramp[i] = if self.has(i, Fault::Fan) { (self.ramp[i] + dt / 120.).min(1.) } else { (self.ramp[i] - dt / 40.).max(0.) };
            self.heat[i] = if self.has(i, Fault::Heat) { (self.heat[i] + dt / 10.).min(16.) } else { self.heat[i] * (-dt / 100.).exp() };
            own[i] =
                if is_cooling(i) { 4.5 * self.ramp[i] } else { 7. * self.ramp[i] + if self.has(i, Fault::Power) { USUAL[i][1] * 0.48 } else { 0. } };
        }
        let mut target = own;
        for (i, to) in target.iter_mut().enumerate().filter(|(i, _)| !is_cooling(*i)) {
            let lane = i / LANE;
            let (left, right_end) = (lane * LANE, lane * LANE + 5);
            let right = (i % LANE) as f64 / 5.;
            *to += 26. * ((1. - right) * self.lost(left) + right * self.lost(right_end)).max(0.)
                + 0.6 * ((1. - right) * self.heat[left] + right * self.heat[right_end]);
            for n in [i - 1, i + 1] {
                if !is_cooling(n) {
                    *to += 0.18 * (self.heat[n] + own[n]);
                }
            }
            for l in [lane.wrapping_sub(1), lane + 1] {
                if l < UNITS / LANE {
                    for c in [l * LANE, l * LANE + 5] {
                        *to += 0.78 * self.ramp[c] + 0.04 * self.heat[c];
                    }
                }
            }
        }
        for i in 0..UNITS {
            self.rise[i] += (target[i] - self.rise[i]) * ease;
        }
    }

    fn measure(&self, i: usize) -> Readings {
        let up = self.rise[i] + self.heat[i];
        let [temp, mut power, mut fan] = USUAL[i];
        if is_cooling(i) {
            let lost = self.lost(i);
            fan *= 1. - lost;
            power *= 1. - 0.65 * lost;
        } else {
            fan = (fan + 140. * up * (1. - self.ramp[i])).min(4500.) * (1. - 0.5 * self.ramp[i]);
        }
        if self.has(i, Fault::Power) {
            power *= 1.4;
        }
        [round(What::Temp, temp + up), round(What::Power, power), round(What::Fan, fan)]
    }

    fn read(&mut self, now: DateTime<Utc>, changes: &mut Vec<Change>) {
        for i in 0..UNITS {
            // A silent unit sends nothing: its open alerts stay as they are, and none can open or close.
            if self.has(i, Fault::Silent) {
                continue;
            }
            if is_cooling(i) && self.lost(i) < -0.1 && !self.helped[i] {
                self.helped[i] = true;
                self.note(now, format!("{} speeds up to help the other cooling unit in its lane.", unit_name(i)));
            }
            self.last[i] = self.measure(i);
            self.last_seen[i] = now;
            for what in What::ALL {
                self.judge(i, what, now, changes);
            }
        }
        if let Some(sim) = &mut self.simulation
            && !sim.over
            && self.open.is_empty()
            && !sim.faults.iter().any(|f| f.on)
        {
            sim.over = true;
            self.note(now, "All units are back within limits.".into());
        }
    }

    fn judge(&mut self, unit: usize, what: What, now: DateTime<Utc>, changes: &mut Vec<Change>) {
        let value = self.last[unit][what as usize];
        let limits = self.limits[unit][what as usize];
        let is = severity(what, value, limits);
        let at = self.open.iter().position(|a| a.unit == unit && a.what == what);
        match (at, is) {
            (None, 0) => {}
            (None, _) => {
                let alert = Alert {
                    id: self.next_id,
                    unit,
                    what,
                    severity: is,
                    value,
                    limit: limits[is as usize - 1],
                    opened_at: now,
                    closed_at: None,
                    ack: None,
                };
                self.next_id += 1;
                self.note(now, format!("{}: {}, {}.", word(is), alert.title(), show(what, value)));
                self.open.push(alert.clone());
                changes.push(Change { alert, notify: true });
            }
            (Some(at), 0) => {
                let mut alert = self.open.remove(at);
                alert.value = value;
                alert.closed_at = Some(now);
                self.note(now, format!("{}: back within its limit at {}. Alert closed.", unit_name(unit), show(what, value)));
                changes.push(Change { alert, notify: false });
            }
            (Some(at), _) => {
                let alert = &mut self.open[at];
                alert.value = value;
                let (was, limit) = (alert.severity, limits[is as usize - 1]);
                if was != is || alert.limit != limit {
                    alert.severity = is;
                    alert.limit = limit;
                    let alert = alert.clone();
                    if was != is {
                        self.note(now, format!("{}: {}, {}.", word(is), alert.title(), show(what, value)));
                    }
                    let worse = is > was;
                    changes.push(Change { notify: worse && alert.ack.is_none(), alert });
                }
            }
        }
    }

    pub fn units(&self) -> Vec<UnitNow> {
        (0..UNITS)
            .map(|i| {
                let silent = self.quiet_for[i] >= NO_DATA_AFTER;
                let over = if silent { [0; 3] } else { What::ALL.map(|w| severity(w, self.last[i][w as usize], self.limits[i][w as usize])) };
                UnitNow {
                    name: unit_name(i),
                    status: if silent { "none" } else { ["normal", "warning", "critical"][over.into_iter().max().unwrap_or(0) as usize] },
                    readings: (!silent).then_some(self.last[i]),
                    over,
                    limits: self.limits[i],
                    own_limits: self.limits[i] != original_limits(i),
                    last_seen: self.last_seen[i],
                    usual_temp: USUAL[i][0],
                }
            })
            .collect()
    }

    /// Readings sent by the units that reported in the latest second.
    pub fn reported(&self, now: DateTime<Utc>) -> Vec<(usize, Readings)> {
        (0..UNITS).filter(|&i| self.last_seen[i] == now).map(|i| (i, self.last[i])).collect()
    }
}

fn word(severity: u8) -> &'static str {
    if severity == 2 { "Critical" } else { "Warning" }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;

    const COOLING_B2: usize = 11;
    const RACK_B3: usize = 9;

    struct Run {
        engine: Engine,
        now: DateTime<Utc>,
        changes: Vec<Change>,
    }

    impl Run {
        fn new() -> Run {
            let now = DateTime::from_timestamp(1_800_000_000, 0).unwrap();
            Run { engine: Engine::new(vec![], 1, now), now, changes: vec![] }
        }
        fn start(&mut self, unit: usize, fault: Fault) {
            self.engine.start_fault(&[unit], fault, "Priya", self.now);
        }
        fn seconds(&mut self, n: usize) {
            for _ in 0..n {
                self.now += Duration::seconds(1);
                self.changes.extend(self.engine.tick(self.now));
            }
        }
        fn alert(&self, unit: usize, what: What) -> Option<&Alert> {
            self.engine.open.iter().find(|a| a.unit == unit && a.what == what)
        }
    }

    #[test]
    fn a_reading_equal_to_the_limit_is_within_it() {
        assert_eq!(severity(What::Temp, 27.0, [27., 32.]), 0);
        assert_eq!(severity(What::Temp, 27.1, [27., 32.]), 1);
        assert_eq!(severity(What::Temp, 32.0, [27., 32.]), 1);
        assert_eq!(severity(What::Temp, 32.1, [27., 32.]), 2);
        assert_eq!(severity(What::Fan, 900., [900., 600.]), 0);
        assert_eq!(severity(What::Fan, 899., [900., 600.]), 1);
        assert_eq!(severity(What::Fan, 599., [900., 600.]), 2);
        assert_eq!(round(What::Temp, 27.04), 27.0);
    }

    #[test]
    fn an_edit_is_all_or_nothing_and_keeps_what_was_left_empty() {
        let mut engine = Run::new().engine;
        engine.limits[RACK_B3][0] = [20., 40.];
        let both = [RACK_B3, COOLING_B2];
        let edited = engine.edited_limits(&both, &[[Some(25.5), None], [None; 2], [None; 2]]).unwrap();
        assert_eq!(edited, [[[25.5, 40.], [8., 9.5], [1500., 1000.]], [[25.5, 32.], [8., 9.5], [900., 600.]]]);

        let wrong = engine.edited_limits(&both, &[[Some(35.), None], [None, Some(8.)], [None, Some(900.)]]).unwrap_err();
        assert_eq!(wrong["temp1"], "Critical must be higher than the warning limit, 35 °C on Cooling B2.");
        assert_eq!(wrong["power1"], "Critical must be higher than the warning limit, 8 kW on Rack B-03.");
        assert_eq!(wrong["fan1"], "Critical must be lower than the warning limit, 900 rpm on Cooling B2.");
        assert!(engine.edited_limits(&both, &[[Some(-1.), None], [None; 2], [None; 2]]).unwrap_err().contains_key("temp0"));
        assert!(engine.edited_limits(&both, &[[None; 2], [None, Some(f64::INFINITY)], [None; 2]]).unwrap_err().contains_key("power1"));
        assert_eq!(engine.limits[RACK_B3][0], [20., 40.]);
    }

    #[test]
    fn new_limits_apply_from_the_next_reading() {
        let mut run = Run::new();
        run.engine.limits[RACK_B3][0] = [20., 32.];
        assert!(run.engine.open.is_empty());
        run.seconds(1);
        let first = run.alert(RACK_B3, What::Temp).unwrap().clone();
        assert_eq!((first.severity, first.limit), (1, 20.));
        // Still a warning, with another limit: the same alert, and phones stay quiet.
        run.engine.limits[RACK_B3][0] = [21., 32.];
        run.changes.clear();
        run.seconds(1);
        assert_eq!((run.engine.open[0].id, run.engine.open[0].limit), (first.id, 21.));
        assert!(run.changes.len() == 1 && !run.changes[0].notify);
        run.engine.limits[RACK_B3] = original_limits(RACK_B3);
        run.changes.clear();
        run.seconds(1);
        assert!(run.engine.open.is_empty());
        assert_eq!(run.changes[0].alert.limit, 21., "a closed alert keeps the limit that was crossed");
    }

    #[test]
    fn nothing_is_over_a_limit_without_a_fault() {
        let mut run = Run::new();
        run.seconds(60);
        assert!(run.changes.is_empty());
        assert!(run.engine.units().iter().all(|u| u.status == "normal"));
    }

    #[test]
    fn a_slow_cooling_fan_heats_the_nearest_racks_most_and_its_partner_helps() {
        let mut run = Run::new();
        run.start(COOLING_B2, Fault::Fan);
        run.seconds(90);
        assert!(run.alert(COOLING_B2, What::Fan).is_some());
        assert!(run.alert(RACK_B3, What::Temp).is_some());
        assert!(run.engine.rise[10] > run.engine.rise[7]);
        assert!(run.engine.last[6][2] > USUAL[6][2], "Cooling B1 speeds up");
    }

    #[test]
    fn an_escalating_alert_keeps_its_identity_and_notifies_twice_at_most() {
        let mut run = Run::new();
        run.start(RACK_B3, Fault::Heat);
        run.seconds(5);
        let first = run.alert(RACK_B3, What::Temp).unwrap().clone();
        assert_eq!((first.severity, first.limit), (1, 27.));
        run.seconds(40);
        let now = run.alert(RACK_B3, What::Temp).unwrap();
        assert_eq!((now.id, now.opened_at, now.severity, now.limit), (first.id, first.opened_at, 2, 32.));
        assert_eq!(run.changes.iter().filter(|c| c.alert.id == first.id && c.notify).count(), 2);
    }

    #[test]
    fn an_acknowledged_alert_stays_open_and_does_not_notify_again() {
        let mut run = Run::new();
        run.start(RACK_B3, Fault::Heat);
        run.seconds(5);
        run.engine.open[0].ack = Some(Ack { by: "Marcus".into(), at: run.now });
        run.changes.clear();
        run.seconds(40);
        let alert = run.alert(RACK_B3, What::Temp).unwrap();
        assert_eq!(alert.severity, 2);
        assert_eq!(alert.ack.as_ref().unwrap().by, "Marcus");
        assert!(!run.changes.iter().any(|c| c.alert.id == alert.id && c.notify));
    }

    #[test]
    fn a_silent_unit_keeps_its_open_alert_and_shows_no_data() {
        let mut run = Run::new();
        run.start(RACK_B3, Fault::Heat);
        run.seconds(10);
        let id = run.alert(RACK_B3, What::Temp).unwrap().id;
        run.start(RACK_B3, Fault::Silent);
        run.seconds(200);
        assert_eq!(run.alert(RACK_B3, What::Temp).unwrap().id, id);
        let unit = &run.engine.units()[RACK_B3];
        assert_eq!((unit.status, unit.readings), ("none", None));
        assert!(run.engine.reported(run.now).iter().all(|(u, _)| *u != RACK_B3));
    }

    #[test]
    fn alerts_close_by_themselves_after_the_fault_stops() {
        let mut run = Run::new();
        run.start(COOLING_B2, Fault::Fan);
        run.seconds(90);
        run.engine.stop_faults(None, "Priya", run.now);
        assert!(!run.engine.open.is_empty(), "stopping a fault does not close alerts at once");
        run.seconds(180);
        assert!(run.engine.open.is_empty());
        assert!(run.engine.simulation.as_ref().unwrap().over);
        let opened = run.changes.iter().filter(|c| c.alert.closed_at.is_none()).map(|c| c.alert.id).collect::<std::collections::HashSet<_>>();
        let closed: Vec<_> = run.changes.iter().filter(|c| c.alert.closed_at.is_some()).map(|c| c.alert.id).collect();
        assert_eq!(opened.len(), closed.len(), "each alert closes exactly once");
    }

    #[test]
    fn a_new_fault_replaces_the_one_on_that_unit_and_pause_holds_everything() {
        let mut run = Run::new();
        run.start(RACK_B3, Fault::Heat);
        run.start(RACK_B3, Fault::Power);
        let sim = run.engine.simulation.as_mut().unwrap();
        assert_eq!(sim.faults.len(), 1);
        sim.paused = true;
        run.seconds(30);
        assert_eq!(run.engine.simulation.as_ref().unwrap().elapsed, 0.);
    }

    #[test]
    fn a_silent_unit_becomes_no_data_during_a_pause_and_is_logged_once() {
        let mut run = Run::new();
        run.start(RACK_B3, Fault::Silent);
        run.engine.simulation.as_mut().unwrap().paused = true;
        run.seconds(29);
        assert_eq!(run.engine.units()[RACK_B3].status, "normal");
        run.seconds(60);
        assert_eq!(run.engine.units()[RACK_B3].status, "none");
        let log = &run.engine.simulation.as_ref().unwrap().log;
        assert_eq!(log.iter().filter(|l| l.text.contains("stopped reporting")).count(), 1);
    }

    #[test]
    fn names_and_places_match_the_floor() {
        assert_eq!((unit_name(9), place(9)), ("Rack B-03".into(), "Lane B, position 3".into()));
        assert_eq!((unit_name(11), place(11)), ("Cooling B2".into(), "Lane B, right end of the row".into()));
    }
}
