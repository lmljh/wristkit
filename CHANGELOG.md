# Changelog

## 0.1.0 (unreleased, not on npm yet)

- `createWrist()` for the Neural Band wrist sensor on Meta Ray-Ban Display web apps. It handles marker detection, quaternion order, settling and re-settling, retry with backoff, and pausing while the page is hidden.
- `gravityRoll()`: roll anchored to gravity that neither leaks nor drifts, with a confidence value.
- Laser pointer with One Euro smoothing, tilt, and flick detection.
- `wristkit/simulator`: a desktop stand-in for the sensor, driven by mouse and keyboard or programmatically.
- Demo app (Slipstream, Dial, Pointer), deployed to GitHub Pages with a Meta Wearables manifest and an add-to-glasses QR code.
- Demo: on-screen Back on every screen, band status on wrist screens, and the ship holds course while the stream re-settles.
- Not yet verified on hardware.
