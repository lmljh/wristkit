# Contributing

Thanks for helping. wristkit is small on purpose: no runtime dependencies, one job.

## Setup

```bash
npm ci
npm run dev        # demo at http://localhost:5173/?sim
npm run check      # must pass before a PR
npm run test:e2e   # browser checks, needs Google Chrome
```

## What helps most

- **Device reports.** If you own Meta Ray-Ban Display and a Neural Band, open an issue with the "Device report" template. Say which wrist the band is on, what you did, and what the demo showed. Sign conventions and settle timings are verified on hardware only through reports like these.
- **Bug reports with a reproduction.** The simulator (`installWristSimulator`) can usually reproduce a problem in a unit test.
- **New derived inputs** (for example a gesture you find reliable). Please include tests on synthetic quaternion streams.

## Rules of the road

- Keep the library free of runtime dependencies and DOM rendering.
- Every behaviour change needs a test. Math changes need a property test across poses, like `gravityRoll` in `test/math.test.ts`.
- Don't claim hardware behaviour in docs or code comments unless it is in Meta's documentation or a device report. Say which one it is.
- Be kind. This project follows the [Contributor Covenant](https://www.contributor-covenant.org/version/2/1/code_of_conduct/).
