# wristkit

Wrist input for Meta Ray-Ban Display web apps. wristkit reads the Neural Band's orientation sensor and gives you wrist twist, a forearm pointer, tilt and flick gestures. The twist reading is measured against gravity, so it stays put over a long session. The library is 3.2 KB gzipped, and it comes with a desktop simulator so you can build wrist controls with a mouse before you have the glasses.

**Status: alpha.** Tested with unit tests, and in desktop Chrome with the simulator. Not yet verified on the glasses ([details](#verification-status)).

[**Try it in your browser (simulated wrist)**](https://lmljh.github.io/wristkit/?sim) · [Demo for the glasses](#try-the-demo-on-your-glasses) · [API](#api) · [Simulator](#simulator)

<img src="docs/demo.gif" alt="Slipstream: a ship steered through gates by wrist roll, then a dial set by twisting. Right panel shows the simulated wrist pose." width="720">

<img src="docs/img/slipstream.png" alt="Slipstream game" width="236"> <img src="docs/img/dial.png" alt="Dial" width="236"> <img src="docs/img/pointer.png" alt="Pointer targets" width="236">

<sub>Recorded in desktop Chrome with the built-in simulator driving the wrist. This is not footage from the glasses.</sub>

```ts
import { createWrist } from 'wristkit';

const wrist = createWrist();
wrist.on('frame', (f) => {
  ship.x = f.roll;          // gravity-anchored twist, radians
  cursor.move(f.pointer);   // forearm as a laser pointer, x/y in [-1, 1]
});
wrist.on('flick', (dir) => dir === 'right' && nextPage());
await wrist.start();        // resolves once the sensor is opened; listen for status 'ready'
```

## Why

Display web apps can read the band through a `RelativeOrientationSensor` with `sensorId: 'emg-wrist'`. What you get is a raw quaternion, and Meta's docs list a number of quirks to handle before it works as a control. I took these from Meta's [Web Apps documentation](https://wearables.developer.meta.com/docs/develop/webapps) ([sensors and wrist orientation](https://wearables.developer.meta.com/docs/develop/webapps/build/sensors-and-location/)) on 2026-12-02, not from testing on a device.

| Quirk | What wristkit does |
| --- | --- |
| The `__imuQuatWrapped` marker is injected *after* page load | Polls for it, then resolves `start()` |
| A bare `RelativeOrientationSensor` on other hosts is the browser's own sensor, which silently ignores `sensorId` | Never constructs the sensor without the marker |
| Current builds send components **w-first**, not W3C order | Reads `__imuQuatOrder`, reorders once at the boundary |
| The frame mirrors once the runtime learns which wrist the band is on, so early readings jump | Waits for the stream to settle, re-settles on a jump, then captures the reference pose |
| The simple twist formula leaks when the arm moves, and re-referencing it drifts | `gravityRoll()`: roll measured against gravity, so it neither leaks nor drifts ([how](#how-the-drift-free-roll-works)) |
| Heading has no magnetometer and drifts | Pointer yaw is an offset from a reference you can `recenter()` |
| `NotReadableError` when the band isn't worn | Retries with exponential backoff; `NotAllowedError` is final |
| Leaving the band streaming costs battery | Stops the sensor while the page is hidden |

## Install

```bash
npm install github:lmljh/wristkit
```

It has no runtime dependencies and ships as ESM with TypeScript types. It isn't on npm yet. `createWrist` plus its inputs is 8.6 KB minified and 3.2 KB gzipped; the simulator is 1.5 KB gzipped. Reproduce with `npm run build && npm run size`.

## API

### `createWrist(options?) → Wrist`

| Member | |
| --- | --- |
| `start(): Promise<WristStatus>` | Detect the band and open the sensor. Resolves with the status at that moment, usually `settling`. Listen for `ready`, or `unavailable` / `denied`. |
| `stop()` | Release the sensor |
| `recenter()` | Make the current pose the zero for pointer, tilt and roll |
| `status` | `idle` `detecting` `settling` `ready` `retrying` `paused` `unavailable` `denied` `stopped` |
| `latest` | Last `WristFrame`, for game loops that poll at 30 Hz. `null` until `ready`, and cleared by `stop()` |
| `order` | Quaternion order in use: `'wxyz'` (current builds) or `'xyzw'` |
| `on('frame' \| 'status' \| 'flick', fn)` | Subscribe; returns an unsubscribe function |

Each **`WristFrame`** holds:

- `roll`: gravity-anchored twist relative to the reference, in radians.
- `rollAbsolute`: the same twist relative to level.
- `rollConfidence`: 0 to 1. It falls to 0 as the forearm nears vertical, where gravity can't resolve roll.
- `tilt`: forearm raise relative to the reference, in radians.
- `pointer`: One Euro-smoothed position, `x`/`y` in [-1, 1], with +y pointing down.
- `rawPointer`: the same position without smoothing.
- `quaternion`: W3C order.
- `timestamp`, `dt`: when the reading was delivered, and the time since the previous one.

**Options:**

| Option | Default |
| --- | --- |
| `pointerRange` | `{ horizontalDeg: 22, verticalDeg: 16 }` |
| `smoothing` | `{ minCutoff: 1.2, beta: 0.02, dCutoff: 1.0 }` (One Euro), or `false` |
| `flick` | `{ minSpeedDegPerSec: 220, minSwingDeg: 18, windowMs: 160, refractoryMs: 350 }`, or `false` |
| `settle` | `{ minMs: 500, quietMs: 400, jumpDeg: 45, jumpSpeedDegPerSec: 1500 }`. A frame jump means more than 45° that also implies a speed no wrist reaches |
| `retry` | `{ maxAttempts: 6, baseDelayMs: 500 }` |
| `pauseWhenHidden` | `true` |
| `detectTimeoutMs` | `4000` |
| `frequency` | unset; passed to the sensor as a hint (Meta's docs say it isn't honoured yet) |
| `env` | globals; override `window`, `document`, `now` and timers for tests |

Flick directions are `left` `right` `up` `down` `twist-cw` `twist-ccw`. Twists are named as the wearer sees them, looking down their own forearm. Positive `roll` is the top of the wrist turning to the right, which is clockwise to the wearer.

### Pure helpers

Use these if you'd rather own the sensor yourself:

- `gravityRoll(q)` returns `{ angle, confidence }`.
- `twistAngle(q)`: the simple projection from Meta's docs.
- `forearmPitch(q)`, `forearmHeading(q)`, `forearmDirection(q)`.
- `pointerFrom(q, reference, range)` and `captureReference(q)`.
- `toW3C(raw, order)`, `rotate`, `multiply`, `angleBetween`, `wrapAngle`.
- `FlickDetector`, `OneEuroFilter`.
- `hasWristSensor()`, `waitForWristSensor()`, `wristQuaternionOrder()`.

### Simulator

```ts
import { installWristSimulator } from 'wristkit/simulator';

const sim = installWristSimulator({ settleFlipMs: 800, driftDegPerSec: 0.5 });
sim.setPose({ yaw: -10, pitch: 5, roll: 30 }); // degrees
```

The simulator installs a stand-in `RelativeOrientationSensor` that follows the documented runtime behaviour:

- the marker arrives late;
- readings come w-first, unless you set `advertiseOrder: 'xyzw'`;
- the frame can be mirrored for the first moments of a stream (`settleFlipMs`);
- heading can drift (`driftDegPerSec`);
- the first starts can fail with `NotReadableError` (`failStarts`), or every start with `NotAllowedError` (`deny`).

By default your mouse aims the forearm, and Q/E or the scroll wheel rolls it. It models what Meta's docs describe and hasn't been checked against a real band.

To use it in your own app during development:

```ts
if (import.meta.env.DEV) (await import('wristkit/simulator')).installWristSimulator();
const wrist = createWrist(); // unchanged: it finds the simulated band
```

## Try the demo on your glasses

The demo app has three screens:

- **Slipstream**: steer through gates by rolling your wrist.
- **Dial**: twist to set a value.
- **Pointer**: aim your forearm at targets and pinch to pop them.

Every screen also works with D-pad swipes when no band is available.

1. On your phone, scan this QR code. It encodes Meta's add-a-web-app deep link (`fb-viewapp://web_app_deep_link`), in the format used by Meta's [official publish script](https://github.com/meta/meta-wearables-webapp). Not yet tested on a device.<br>
   <img src="docs/qr-add-to-glasses.png" alt="QR code: add wristkit to Meta Ray-Ban Display" width="160">
2. Or add it manually: **Meta AI app → Devices → Display Glasses settings → App connections → Web apps → Add a web app**, with the URL `https://lmljh.github.io/wristkit/`.

The menu path is from the [meta-wearables-webapp README](https://github.com/meta/meta-wearables-webapp#4-deploy-to-glasses). Web apps added by URL currently need Developer Mode on the glasses.

## How the drift-free roll works

Meta's docs give a simple formula: project the quaternion onto the forearm axis. It leaks. Point your arm somewhere new and the reading changes even though your wrist didn't turn. Re-capturing the reference fixes the leak but adds slow geometric drift. The docs suggest anchoring roll to gravity instead without giving code, so `gravityRoll()` does that:

1. Rotate the forearm axis `f` (+Y) and the across-forearm axis `a` (+X) into the world.
2. Project world-up onto the plane perpendicular to `f`. The length of that projection is the **confidence**: 1 with the arm level, 0 with it vertical.
3. Roll is the angle of `a` within that plane, measured from horizontal.

Since gravity doesn't move, the zero holds for a whole session. Across a grid of 125 poses (yaw −60° to 70°, pitch −50° to 55°, roll −60° to 75°), the unit tests measure:

- `gravityRoll` error below 1e-6°;
- `twistAngle` error above 10°.

## Verification status

| Level | Status |
| --- | --- |
| Unit tests (math, lifecycle, retries, settling, flicks, game) | 53 passing, `npm test` |
| Browser end-to-end at 600×600 in desktop Chrome, with the simulator and with D-pad-only, including 4× CPU throttling | 38 checks passing, `npm run test:e2e` |
| Meta Ray-Ban Display hardware | **Not yet verified.** Everything below comes from Meta's docs, not from a device test: the axis conventions (forearm +Y, world up +Z), which way +roll and +x point, the settle timings, the default pointer range (22°/16°), the 30 Hz panel, Back mapping to browser history, and the QR deep link. Device reports are welcome ([template](.github/ISSUE_TEMPLATE/device_report.yml)). |

## Develop

```bash
npm ci
npm run dev          # demo at http://localhost:5173/?sim
npm run check        # typecheck + unit tests + library build + demo build
npm run test:e2e     # browser checks (needs Google Chrome installed)
```

The project has three parts:

- `src/`: the library.
- `demo/`: the demo app, served on GitHub Pages.
- `e2e/`: browser checks.

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). If you have the glasses, a device report helps the most, for example whether +roll goes the way you'd expect on your wrist.

## License

MIT © lmljh. Not affiliated with or endorsed by Meta Platforms or EssilorLuxottica. "Meta", "Ray-Ban" and "Neural Band" are trademarks of their owners.
