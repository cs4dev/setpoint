# Setpoint v1: specification

The rules behind the screens. Comments in the code and the tests refer to these criteria. Labels such as `[screen: unit]` name the screens in the design mockup, which is not in this repository.

## 1. Problem

Data-center staff need to know which unit needs attention, and the likely cause, before equipment overheats or shuts down. The control room, the technician on the floor and the site manager need the same facts, each on their own device. None of them may mistake old data for live data, or an AI guess for a confirmed cause.

## 2. Scope

### In scope
- One site with one floor: 4 lanes (A to D), 24 units. Each lane is a cooling unit, 4 racks, a cooling unit.
- Three readings per unit: temperature (°C), power draw (kW), fan speed (rpm).
- Warning and critical limits per unit, alerts, acknowledgement and alert history.
- A likely cause for each alert, written by AI and always labelled as unconfirmed.
- Live 3D floor and an all-readings view.
- Fault simulator. **All equipment in v1 is simulated**, as the approved Simulator screen states.
- Phone screens with push notifications.
- Site summary and incident pages in plain language.
- One procedure, for a cooling unit whose fan is slow: AI drafts it from sample documents, an engineer approves it, a technician follows it on the phone.

### Out of scope
- Connecting to real equipment or an existing monitoring system.
- More than one site or floor, and adding, moving or removing units in the app.
- Individual accounts, roles, permissions and password reset.
- Queued or offline acknowledgement.
- Manual closing, assigning, commenting on or snoozing alerts.
- Email, SMS and phone-call alerts; reports and exports.
- Uploading documents, a library of procedures, and procedures for other alerts.
- Controlling equipment. Setpoint only reads and reports.

## 3. Definitions

| Term | Meaning |
|---|---|
| Over a limit | Temperature or power draw **above** the limit, or fan speed **below** it. A reading equal to the limit is within it. Comparison uses the rounded value shown on screen. |
| Rounding | Temperature and power draw to 1 decimal, fan speed to a whole number. |
| Alert | One reading on one unit that is over a limit. A unit can have up to three open alerts. |
| Acknowledge | Record who is handling an alert. It does not change the alert's severity or close it. "I'm on it" on the phone is the same action. |
| Incident | An alert as the facility manager sees it, in plain language. "Picked up" means acknowledged. |
| No data | One unit has stopped reporting while others still report. |
| Procedure | The steps to bring a slow cooling fan back, written for one alert. |
| Sample document | A made-up safety rule, fan manual or cooling drawing. The drawing has revisions; a new one feeds every cooling fan from a different panel and switch. |
| Feed lost | The screen is no longer receiving any updates. |

### Original limits

| | Rack: warning | Rack: critical | Cooling unit: warning | Cooling unit: critical |
|---|---|---|---|---|
| Temperature above | 27 °C | 32 °C | 27 °C | 32 °C |
| Power draw above | 8 kW | 9.5 kW | 8 kW | 9.5 kW |
| Fan speed below | 1500 rpm | 1000 rpm | 900 rpm | 600 rpm |

### Timing values

| Name | Value |
|---|---|
| Reading interval | Each unit reports every 1 second |
| Screen delay | A new reading or alert shows on every open screen within 2 seconds |
| Feed lost after | 10 seconds without an update |
| No data after | 30 seconds without a reading from a unit |
| Push delay | Sent within 5 seconds of the alert opening |
| AI summary time limit | 30 seconds, then shown as failed |
| History kept | Readings for 7 days, alerts for 90 days |

## 4. Acceptance criteria

Each line is pass or fail. The tag names the approved screens that show it.

### Sign-in
- **AC-1** A person signs in with a name and the shared site password; the name is recorded on every acknowledgement they make. [screen: login, phone-login]
- **AC-2** An empty name or a wrong password is refused, the typed name is kept, and a wrong password shows "That password is not correct. Check it and try again." [screen: login-error]
- **AC-78** An eye button in the site password field shows or hides the password; it starts hidden. [screen: login, phone-login]
- **AC-3** "Sign in" on the desktop opens the floor, and "Sign in to site summary" opens the site summary. [screen: login, overview, site-summary]
- **AC-4** A phone stays signed in after the app or browser is closed, until the site password is changed. [screen: phone-login]
- **AC-75** The signed-in name is shown with "Sign out", which ends that sign-in on the server and stops notifications to that phone. [screen: overview, phone-alerts, login, phone-login]
- **AC-5** No reading, alert or limit is returned by the server to a request that is not signed in. [non-visual]
- **AC-6** The site password is never stored in plain text or written to a log. [non-visual]

### Floor
- **AC-7** The floor shows all 24 units in their real positions, with counts of critical, warning, no-data and normal units that add up to 24. [screen: overview, overview-normal, overview-missing]
- **AC-8** Every status is shown by an icon or a word as well as a colour. [screen: overview, alerts, phone-units]
- **AC-9** Open alerts are ordered critical first, then oldest first. [screen: overview, alerts, phone-alerts]
- **AC-10** The 3D floor can be turned, zoomed and shown full screen by mouse, touch and keyboard: Z zooms, F toggles full screen, Esc steps back out. The Z and F keys do nothing while a person is typing in a field. [screen: overview]
- **AC-11** Clicking a unit in the 3D floor moves the view to that unit and shows its readings and a way to open it. [screen: overview]
- **AC-12** "All readings" shows the three readings of all 24 units without the 3D floor; it is shown automatically on a device that cannot display 3D. [screen: overview]
- **AC-13** With no open alerts and every unit reporting, the floor says so and names the last closed alert. [screen: overview-normal]
- **AC-14** A device set to reduce motion gets no camera flight or animated equipment. [screen: overview]

### Data age
- **AC-15** Every signed-in desktop screen with live data shows the age of the last reading. [screen: overview, unit-live, alerts]
- **AC-16** When the feed is lost, the floor says how long ago, marks every reading as old, states that later alerts are not shown, reconnects by itself and offers "Reconnect now". [screen: overview-stale]
- **AC-17** A unit with no data shows no current values, the time of its last reading, and "No data"; it is never counted as normal. [screen: overview-missing, phone-units-missing]
- **AC-18** When a unit stops reporting, its open alerts stay open and are not closed by the missing data. [non-visual]

### Alerts
- **AC-19** An alert opens on the first reading over a limit and records the unit, the reading, the limit crossed and the time. [screen: unit-live, alerts]
- **AC-20** An open alert that moves between warning and critical stays the same alert, keeps its opening time and its acknowledgement, and shows the new severity. [screen: unit-live]
- **AC-21** An alert closes by itself on the first reading back within its warning limit, and only then. [screen: alerts, phone-recovered]
- **AC-22** Acknowledging records the name and time, shows them on every signed-in screen, and leaves the alert open at the same severity. [screen: unit-acknowledged, fan-acknowledged, phone-taken]
- **AC-23** When two people acknowledge the same alert, the first is recorded and the second is shown who has it. [non-visual]
- **AC-24** The alerts page lists open alerts first, then closed alerts newest first, with state, unit, what happened, opened, closed and acknowledged by. [screen: alerts]

### Unit page
- **AC-25** Every unit has a page with its lane and position, current status, three charts covering the last 30 minutes with both limits drawn, and its open alerts. [screen: unit-live, unit]
- **AC-26** The chart readings are also available as a table. [screen: unit]
- **AC-27** The chart of the reading with the most severe open alert comes first. [screen: unit, unit-ai-ready]
- **AC-28** An address for an unknown page or unit shows "This page does not exist" and a way back to the floor. [screen: not-found]

### AI suggestion
- **AC-29** When an AI key is set, each alert gets a suggestion with what changed, up to two likely causes and what to check first. [screen: unit, unit-ai-ready]
- **AC-30** Every AI-written text, on every device, carries a label saying it is a suggestion and not confirmed. [screen: unit, unit-ai-ready, phone-alert, incident, simulator-running]
- **AC-31** The suggestion shows when it was written and which readings it used. [screen: unit, unit-ai-ready]
- **AC-32** While a suggestion is being written, the readings, the limit and Acknowledge all work. [screen: unit-ai-pending]
- **AC-33** A failed suggestion says the alert and readings are not affected and offers "Try again". [screen: unit-ai-failed]
- **AC-34** No AI output opens, closes, acknowledges or changes the severity of an alert. [non-visual]
- **AC-35** Names of people and the site password are never sent to the AI service. [non-visual]

### Procedures
- **AC-79** An open "fan is slow" alert on a cooling unit offers "Draft procedure". While it is written, or when it fails, the alert and Acknowledge work as before, and a failure offers "Try again". [screen: unit-ai-ready, procedure-writing, procedure-failed]
- **AC-80** Each step names the document and section it comes from, and that text can be read beside it. A step without an existing source is flagged. [screen: procedure-draft]
- **AC-81** A step that names a panel or switch other than the one in the current drawing, or a cooling unit in another lane, is flagged. [screen: procedure-draft]
- **AC-82** Approving is refused while a step is flagged, or while a step is missing for a safety rule that every procedure must cover. Removing one of two steps for the same rule counts as missing. The page says which. [screen: procedure-draft]
- **AC-83** An engineer can change, remove and put back steps of a draft. A changed step names who changed it. [screen: procedure-draft]
- **AC-84** Only a person can approve or reject, the name and time are recorded, and an approval counts only for the exact text that was on that person's screen. [screen: procedure-approved, procedure-rejected]
- **AC-85** The technician never sees a draft or a rejected procedure. The phone says that no steps are approved. [screen: phone-procedure-waiting]
- **AC-86** On the phone, approved steps are ticked off in order, the last tick can be undone, and the desktop shows the progress. [screen: phone-procedure, procedure-approved]
- **AC-87** A new drawing withdraws every procedure approved for an earlier one at once. The phone says to stop work, and no step can be ticked off. [screen: phone-procedure-changed, procedure-review]
- **AC-88** The review shows both revisions of the drawing and the steps that change. Approving makes a new version, and the technician starts again from step 1. The earlier version stays listed. [screen: procedure-review, procedure-approved-again]
- **AC-89** With no signal, the phone shows the last steps, says that they may have changed, and offers no way to tick them off. [screen: phone-procedure-offline]
- **AC-90** After the last step, the phone shows the current fan speed, and says "back to normal" only when the alert has closed. [screen: phone-procedure-done]
- **AC-91** Every page with steps says that the documents are samples and must not be used on real equipment. [screen: procedure-draft, procedure-approved, phone-procedure]
- **AC-92** Names of people are never sent to the AI service for a draft. Drafts count towards the same hourly limit as suggestions. [non-visual]
- **AC-93** Procedures, approvals, ticks and the current drawing survive a server restart. [non-visual]

### Limits
- **AC-36** A person can select one unit, several units, all racks or all cooling units, and change their limits in one save. [screen: limits]
- **AC-37** Where selected units differ, the field shows "Varies"; leaving it empty keeps each unit's own value. [screen: limits]
- **AC-38** Saving is refused when a value is not a number of 0 or more, when critical temperature or power is not higher than its warning, or when critical fan speed is not lower than its warning. The message is beside the field and nothing is saved for any unit. [screen: limits-error]
- **AC-39** A successful save names the units and the new limits. [screen: limits-saved]
- **AC-40** New limits apply from the next reading; the recorded limits of closed alerts do not change. [screen: limits]
- **AC-41** "Go back to the original limits" restores the table in section 3 for the selected units. [screen: limits]

### Simulator
- **AC-42** A person can start one of four faults on one or more units: fan slows to half over 2 minutes; temperature climbs 1 °C every 10 seconds, up to 16 °C; power draw jumps by 40%; or the unit stops reporting. [screen: simulator]
- **AC-43** Before starting, the page says what to expect from the selected units and fault. [screen: simulator]
- **AC-44** Heat spreads: a slowed cooling fan warms the racks nearest it most, and the other cooling unit in the lane speeds up to help. [screen: simulator-running]
- **AC-45** Simulated readings go through the same limits, alerts and suggestions as any other reading. [screen: simulator-running, unit-live]
- **AC-46** While a fault runs, a person can add faults, pause, run at 1×, 10× or 30×, and stop one fault or all of them. A new fault on a unit replaces its earlier one. [screen: simulator-running]
- **AC-47** After every fault stops, readings return to normal gradually and alerts close as each reading comes back within its limit. [screen: simulator-running]
- **AC-48** The running page keeps a timed log of faults, alerts, acknowledgements and recoveries. [screen: simulator-running]
- **AC-49** There is one simulation for the whole site. While it runs, the signed-in desktop and phone pages that show its readings say that the incident is simulated. On desktop, that notice shows the simulated time and the running faults, and "End it" there ends the simulation. [screen: overview, simulator-running, phone-alerts, site-summary]

### Phone
- **AC-50** The app explains why it wants notifications before the phone's own permission prompt appears, and "Not now" still leads to a working app. [screen: phone-notify]
- **AC-76** On an iPhone where Setpoint is not on the Home Screen, the steps to add it replace the button. [screen: phone-notify]
- **AC-77** A notification about simulated equipment says "Simulated". [screen: phone-push]
- **AC-51** Each new alert sends one push notification with the unit, the problem, the lane and position, the reading and the limit. [screen: phone-push]
- **AC-52** Tapping a notification opens that alert directly. [screen: phone-push, phone-alert]
- **AC-53** The alert page shows the unit's place, "I'm on it" and what to check first without scrolling on a 390 × 844 screen. [screen: phone-alert]
- **AC-54** "I'm on it" shows as taken only after the server confirms it. [screen: phone-taken]
- **AC-55** With no signal, the page shows the last values with their time, says "Not sent", and offers "Try again". Nothing is queued or sent later by itself. [screen: phone-not-sent]
- **AC-56** When the reading is back within its limit, the page shows the closing time, the current reading and how long the problem lasted. [screen: phone-recovered]
- **AC-57** The phone lists open alerts with who has each one, and says when notifications are off. [screen: phone-alerts]
- **AC-58** Any alert can be opened and taken from the phone, not only the newest. [screen: phone-unit-live]
- **AC-59** The empty alert list shows the age of the last reading, so that it cannot be mistaken for a lost feed. [screen: phone-alerts-empty]
- **AC-60** The phone lists all 24 units by lane with live status, readings and how many are reporting. [screen: phone-units, phone-units-missing]

### Site summary
- **AC-61** The first line says in one or two plain sentences whether the site is healthy, or which lane needs attention and why. [screen: site-summary]
- **AC-62** The page lists open incidents and those from the last 7 days, with when each began, who picked it up and how quickly, and when it was back to normal. [screen: site-summary]
- **AC-63** When no data is arriving, the page says the site's health is unknown and since when. It never says healthy. [screen: site-no-data]
- **AC-64** If some units have no data, the first line says so even when all the others are normal. [screen: site-summary]
- **AC-65** An incident page says what happened, what may have caused it and who has it, in plain language. [screen: incident]

### Quality
- **AC-66** Text has a contrast of at least 4.5:1 on every screen. [non-visual]
- **AC-67** Everything except free turning of the 3D floor works by keyboard, with a visible focus mark. [non-visual]
- **AC-68** Phone buttons and links that act as buttons are at least 48 × 48 px. [non-visual]
- **AC-69** No page scrolls sideways at widths from 390 to 2560 px, and desktop pages use the full window width. [non-visual]
- **AC-70** Times use the site's local time and the 24-hour clock. [non-visual]
- **AC-71** With 20 screens open and all 24 units reporting, the screen delay in section 3 is still met. [non-visual]
- **AC-72** Limits, alerts and acknowledgements survive a server restart. [non-visual]

### Deployment
- **AC-73** The same code runs on macOS and on a Linux server. Everything that differs between them (public address, port, time zone, hash of the site password, notification keys, database address, AI key) is an environment variable, and the server refuses to start when a required one is missing. Only the AI key is optional: without it, alerts get no suggestion and everything else works. [non-visual]
- **AC-74** On the public internet every page and request uses HTTPS, plain HTTP redirects to it, and repeated wrong passwords from one address are slowed down. [non-visual]
