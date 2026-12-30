# Setpoint

Setpoint watches data-center equipment in real time. It shows every rack and cooling unit on a live 3D floor, opens an alert when a reading passes its limit, sends it to phones, and suggests a likely cause.

All equipment is simulated. A built-in simulator starts faults, so you can watch an incident from the first reading to the fix.

**Live demo:** [setpoint.cs4dev.io](https://setpoint.cs4dev.io). It needs the site password, so ask me for it. Everyone shares one floor: a fault you start shows on every screen.

![The live floor during a simulated fan fault](docs/floor.png)

<img src="docs/phone.png" width="300" alt="An alert on the phone, with an AI suggestion">

## What it does

- **Live floor:** 24 units in four lanes, updated every second, in 3D or as a plain list of readings.
- **Alerts:** a warning or critical alert for temperature, power and fan speed, and for a unit that stops reporting. The first person to tap "I'm on it" has it, and everyone sees that.
- **Phone notifications:** web push on Android and iPhone. On iPhone, add Setpoint to the Home Screen first.
- **AI suggestions:** Claude reads the last 30 minutes of the lane and suggests a cause, always labelled as unconfirmed. This is optional.
- **Procedure for a slow cooling fan:** Claude drafts the steps from three sample documents, and each step names its source. The server flags a step with no source, or with the wrong panel or switch. An engineer edits and approves the draft, and only then can the technician tick the steps off on the phone. A new drawing withdraws the approved steps until someone reviews them. The documents are made up: do not use the steps on real equipment.
- **Limits:** editable for each unit, applied to the next reading.
- **Site summary:** the state of the site and recent incidents in plain words, for a manager.

![An AI draft of the fan procedure, waiting for an engineer to approve it](docs/procedure.png)

## Built with

Rust and [Rocket](https://rocket.rs), [TimescaleDB](https://github.com/timescale/timescaledb), React and three.js. The 3D floor is modelled in Blender and shared as OpenUSD.

One Rust process serves the API and the built web app. Once a second it moves the simulated floor, checks the limits, stores readings and sends the whole floor to every open screen over server-sent events.

| Path | What it holds |
|---|---|
| `server/src/engine.rs` | The heat model, faults and alert rules |
| `server/src/api.rs` | Sign-in and every route |
| `server/src/push.rs` | Phone notifications |
| `server/src/suggest.rs` | AI suggestions |
| `server/src/procedure.rs` | The fan procedure: sample documents, AI draft, checks and approval |
| `web/src/` | The screens; `floor/` is the 3D view |
| `model/` | The 3D floor: the Blender source and the OpenUSD scene |
| `SPEC.md` | What it must do, criterion by criterion |

## The 3D model

![Lane B, rendered straight from the OpenUSD file](docs/model.png)

The room, racks and cooling units are modelled in **Blender 5.3** ([`model/Setpoint.blend`](model/Setpoint.blend)) and exported to **OpenUSD** ([`model/Setpoint.usdc`](model/Setpoint.usdc)). The picture above is rendered from the USD file.

**How the app uses it.** The browser does not load the USD file. To stay light, it uses two things taken from the Blender scene:

- `web/src/floor/model.json`: the shared shapes, and where each part goes.
- `web/src/floor/*.jpg`: surfaces with their lighting, rendered in Blender.

three.js builds the floor from these and draws the live state on top: status colours, heat glow and activity lights. Nothing live is baked into the pictures.

**What is in the USD scene.** It is in metres with Z up, and holds about 3,900 meshes, 26 materials, 32 lights and 4 cameras. Every unit is a prim with the same name as in the app, so readings can be matched to it by path:

```
/Setpoint
├── Room
├── Lane_A … Lane_D
│   ├── Cooling_B1, Cooling_B2          (Lane B shown)
│   └── Rack_B_01 … Rack_B_04
└── Aisle_A … Aisle_D
    └── Inspection_B                    (a camera in each aisle)
```

**Open it.** To edit the model, open `model/Setpoint.blend` in Blender 5.3 or later. For the USD scene, use **File > Import > Universal Scene Description** in Blender. With the OpenUSD command-line tools, which recent versions of macOS include:

```sh
# List the 24 units
usdtree --simple model/Setpoint.usdc | grep -E '(Rack|Cooling)_[A-D]'

# Render the view above
usdrecord --imageWidth 1440 --complexity high --disableCameraLight \
  --camera /Setpoint/Aisle_B/Inspection_B model/Setpoint.usdc lane-b.png
```

## Run it

You need Docker, a current stable Rust, Node 22.12 or later, and pnpm. The setup script is written for macOS and Linux.

```sh
bash scripts/init.sh          # packages, .env with fresh keys, database
bash scripts/set-password.sh  # the shared site password
bash scripts/run.sh           # builds and starts it
```

Open http://localhost:8790, sign in with any name and the site password, then start a fault from **Simulator**.

- **AI suggestions and procedure drafts:** put a [Claude API key](https://platform.claude.com/settings/keys) in `ANTHROPIC_API_KEY` in `.env`. Each suggestion or draft costs a small amount. Without a key, everything else works.
- **On a phone:** see the next section.

## Set up your phone

There is no app store download. Setpoint is a web app, and phones allow its notifications only over HTTPS.

**1. Give Setpoint an HTTPS address.** It listens on your computer only, so put something with HTTPS in front of it. For a demo, [Tailscale](https://tailscale.com) is a simple way, with no domain and nothing open to the internet. Install it on the computer and on the phone, sign in to the same account on both, and run:

```sh
tailscale serve --bg 8790
```

It prints an address such as `https://my-mac.example.ts.net`. Tailscale may first ask you to turn on HTTPS for your account.

**2. Tell Setpoint its address.** Set it in `.env`, restart with `bash scripts/run.sh`, and use this address on the computer too:

```sh
PUBLIC_URL=https://my-mac.example.ts.net
```

**3. Turn on notifications.**

On an iPhone:

1. Open the address in Safari.
2. Tap **Share**, then **Add to Home Screen**, then **Add**.
3. Open Setpoint **from the new icon** and sign in. iPhone does not allow web notifications from a Safari tab.
4. Tap **Turn on notifications**, then **Allow**.

On Android, open the address in Chrome, sign in, tap **Turn on notifications**, then **Allow**.

**4. Try it.** Lock the phone. On the computer, start a fault from **Simulator**. The alert arrives on the lock screen. Tap it to see the unit, where it stands and what to check first, then tap **I'm on it**.

**If nothing arrives:**

- In the phone's settings, check that notifications are allowed for Setpoint, and that Focus or Do Not Disturb is off.
- If Setpoint says "Notifications are off on this phone", tap **Turn on notifications** below it.
- After a change of address, add Setpoint to the Home Screen again and turn notifications on again. They belong to one address.
- With your own proxy instead of Tailscale, do not compress `/api/events`. Compression holds the live feed back, and the page keeps saying "Connecting".

## Test it

```sh
cargo test --manifest-path server/Cargo.toml
pnpm -C web typecheck && pnpm -C web test
pnpm -C web build && cargo build --manifest-path server/Cargo.toml && node scripts/smoke.mjs
```

The last line plays a whole incident through the API on a throwaway database. It uses a stand-in for the AI service, so it costs nothing.

## Good to know

This is a demo. Everyone shares one site password, names are not verified, and anyone who signs in can start faults and change limits.

## License

[MIT](LICENSE)
