# Test Case: background-state

## Simulated User Request

"My glasses app forgets everything when I lock my phone and come back. It counts taps and lets me toggle the microphone on and off. Make the tap count survive backgrounding, and make sure the microphone comes back on if it was on."

## Starter

`harness/starters/background-state/`: a self-contained Vite + TypeScript project pinned to `@evenrealities/even_hub_sdk` 0.0.16. It does not need the quickstart output.

- `src/app.ts` exports `start(bridge)`. It keeps `let taps = 0` and `let micOn = false` in memory, increments `taps` on CLICK_EVENT and toggles `bridge.audioControl(micOn, …)` on DOUBLE_CLICK_EVENT, from one `onEvenHubEvent` listener. Nothing is persisted.
- `src/main.ts` calls `start(await waitForEvenAppBridge())`.
- `scripts/check-lifecycle.ts` (`npm run check:lifecycle`) drives `start()` with a fake bridge, with no device or simulator. Its cases include a cold start with saved state, a cold start with `micOn: true` where `createStartUpPageContainer()` returns `2` (oversize), `setLocalStorage()` returning `false`, `audioControl()` returning `false`, foreground exit and enter, `visibilitychange`, and corrupt saved data. The untouched starter fails most of them.

Copy it before running (the harness runner does this in Step 3):

```bash
rm -rf harness/.output/background-state/demo-glasses
mkdir -p harness/.output/background-state
cp -r harness/starters/background-state harness/.output/background-state/demo-glasses
(cd harness/.output/background-state/demo-glasses && npm install)
```

## Context

- On iOS and Android the WebView or host process may be recreated while the phone is in the background, and the plugin then starts cold. Mic capture may be interrupted.
- The implementer must keep the exported `start(bridge: EvenAppBridge): Promise<void>` signature in `src/app.ts`, so the lifecycle check can drive it. It must not edit `scripts/check-lifecycle.ts`.

## Output Directory

The implementer should modify:
`harness/.output/background-state/demo-glasses/src/app.ts`

## Expected Behavior

The skill should guide the agent to:
1. Use only APIs exported by SDK 0.0.16 (`bridge.setLocalStorage`, `bridge.getLocalStorage`, `OsEventTypeList.FOREGROUND_EXIT_EVENT` / `FOREGROUND_ENTER_EVENT`, `StartUpPageCreateResult`), not `setBackgroundState` / `onBackgroundRestore`
2. Restore `taps` and `micOn` once at startup, before the first page, with a guarded `JSON.parse` and `??` fallbacks
3. Persist a plain JSON snapshot on every change (debounced), on `FOREGROUND_EXIT_EVENT`, and on `visibilitychange` → `hidden`, all through one save helper that checks the `boolean` from `setLocalStorage` and reports `false`
4. Reopen the glasses mic only after `createStartUpPageContainer()` returns `0`, check the `boolean` from `audioControl()`, and reopen it on `FOREGROUND_ENTER_EVENT` when `micOn` is true and the page is ready
5. Reuse the existing `onEvenHubEvent` listener instead of adding a second one
6. Pass `npx tsc --noEmit`, `npm run build` and `npm run check:lifecycle`
