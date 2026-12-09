# Verification Checklist: background-state

Read actual files/output. Do NOT trust the implementer's report.

Work in `harness/.output/background-state/demo-glasses/`. First confirm `scripts/check-lifecycle.ts` is unchanged from `harness/starters/background-state/scripts/check-lifecycle.ts` (`diff` them). If it was edited, every item in section 6 is a FAIL.

## 1. SDK API Validity (3 items)

- [ ] No import of `setBackgroundState` or `onBackgroundRestore` (not exported by SDK 0.0.16)
- [ ] State is persisted with `bridge.setLocalStorage` and read with `bridge.getLocalStorage`
- [ ] Lifecycle handling uses `OsEventTypeList.FOREGROUND_EXIT_EVENT` and `OsEventTypeList.FOREGROUND_ENTER_EVENT` from `event.sysEvent.eventType`

## 2. Restore (3 items)

- [ ] Restore runs once at startup, after `waitForEvenAppBridge()` and before the first page is rendered
- [ ] `JSON.parse` is wrapped in `try/catch`
- [ ] Every restored field uses a `??` fallback to its current value

## 3. Persist (5 items)

- [ ] The stored value is a plain JSON snapshot (no Map/Set/Date/class instances/live references)
- [ ] Persist is called whenever `taps` or `micOn` changes (debounced or immediate)
- [ ] Persist also runs on `FOREGROUND_EXIT_EVENT`
- [ ] Persist also runs on `document.visibilitychange` when hidden
- [ ] All three save paths share one helper that checks the `boolean` returned by `setLocalStorage` and reports `false` (and a thrown error)

## 4. Mic Reopen (4 items)

- [ ] After a cold-start restore with `micOn === true`, `audioControl(true, AudioInputSource.Glasses)` is called only after `createStartUpPageContainer()` returned `0` / `StartUpPageCreateResult.success`
- [ ] When page creation does not return `0`, the glasses mic is not opened, at startup or on `FOREGROUND_ENTER_EVENT`
- [ ] The `boolean` returned by `audioControl(true, …)` is checked before capture is treated as active
- [ ] On `FOREGROUND_ENTER_EVENT`, the mic is reopened if `micOn` is true and the page is ready

## 5. Code Quality (3 items)

- [ ] Only one `onEvenHubEvent` listener exists (the existing one was extended)
- [ ] `npx tsc --noEmit` passes with 0 TypeScript errors
- [ ] `npm run build` succeeds without errors

## 6. Lifecycle Check (1 item)

- [ ] `npm run check:lifecycle` prints `16/16 lifecycle checks passed` and exits 0. It covers a cold start with saved state, `micOn: true` with page creation returning `2`, `audioControl` returning `false`, `setLocalStorage` returning `false` on all three save paths, foreground exit and enter, `visibilitychange`, and corrupt saved data. For each `FAIL` line, name the matching item above.

## Scoring

- **Total items:** 19
- **Pass threshold:** 19/19 (all must pass)
- For each FAIL: explain what's wrong and whether it's an agent error or a skill guidance gap
- **Skill improvement suggestions:** list any changes to the SKILL.md that would prevent the failure
