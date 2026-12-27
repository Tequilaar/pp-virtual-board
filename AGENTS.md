# PP Virtual Board

## Local checks

- Use the lockfile with `npm ci`. Node 22.12+ or 24, avr-gcc, avr-libc and AVR binutils are needed. Use the existing Chrome installation and Playwright engines.
- `npm run check` runs type checking, unit tests, a single production build and the development and production suites in Chrome and WebKit. Keep localhost ports 5174 and 4174 free.
- For focused checks use `npm run typecheck`, `npm test`, `npm run test:e2e`, or `npm run build` followed by `npm run test:prod`. The two browser commands also run Firefox and, on Windows, Edge. Use `PP_PREBUILT_FIRMWARE=1` only with matching precompiled test firmware.

## Boundaries

- Keep `src/chip`, `src/circuit` and `src/lcd` independent of the DOM and UI. `src/sim` couples them on the `src/clock.ts` timeline. `src/ui` owns rendering, editing and persistence.
- For a new component check parts, occupied holes, validation, placement, circuit solving, simulation events and cleanup, 2D and 3D rendering, interactions, translations and tests. Include disconnected and shorted wiring, live edits and recovery. State model assumptions explicitly.
- When changing timers or avr8js, recheck pin timing and the fast PWM correction against the firmware tests. Keep all three UI languages aligned.
- Preserve the board and program across undo, restore and failed imports. Never overwrite an unread or conflicting draft. Verify exported files can be reimported.

## Compatibility and release

- The wiring schema version is independent of the app version. A change to the meaning of an existing field, footprint or program requires a new schema version, an older reader and round-trip tests. Retain the fixtures in `tests/wiring-v1`. Reject unknown part fields. Use optional top-level `metadata` for descriptions.
- Release checks use the built UI on `/pp-virtual-board/`. Keep simulator inspection hooks out of production. Include complete dependency and embedded asset notices with the build.
- Manual Pages deployment consumes the latest passing main CI attempt and checks the accepted site's digest. An expired or missing artifact requires a fresh CI run. Never rebuild inside the deployment workflow.
