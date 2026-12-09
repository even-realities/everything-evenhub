---
name: background-state
description: Implement background state persistence for Even Hub G2 plugins — analyzes existing plugin code, identifies state that must survive the phone going to the background (on iOS or Android the WebView may be recreated and the plugin started cold), persists it with the SDK's local storage, restores it on startup, and reopens mic/location streams once the page is ready and on foreground. Use when a plugin loses state after the phone goes to the background and returns.
allowed-tools: [Read, Grep, Glob, Bash, Write, Edit]
argument-hint: [source file or directory to analyze]
---

# Background State

Make an Even Hub plugin survive background/foreground transitions using only APIs that ship in `@evenrealities/even_hub_sdk` today: `bridge.setLocalStorage` / `bridge.getLocalStorage` and the `FOREGROUND_EXIT_EVENT` / `FOREGROUND_ENTER_EVENT` system events.

> **Note on `setBackgroundState` / `onBackgroundRestore`:** earlier versions of this skill told agents to import these two functions. They are **not exported by any published SDK version** (checked 0.0.3 through 0.0.16), so code using them fails to compile (`TS2305: Module '"@evenrealities/even_hub_sdk"' has no exported member 'setBackgroundState'`). See [#16](https://github.com/even-realities/everything-evenhub/issues/16). Do not generate them unless the SDK version in the project actually exports them.

## Background

From the [Background & Lifecycle](https://hub.evenrealities.com/docs/build/background-lifecycle) docs: on **both iOS and Android**, do not assume JavaScript, timers or connections keep running after background or lock. The WebView or the host process can be recreated, and the plugin then starts cold. Handle both a resumed WebView and a cold start.

| What happens to the plugin | Platform | What the plugin should do |
|----------------------------|----------|---------------------------|
| WebView resumes | iOS and Android | On foreground, check mic, location and sockets and reopen them if needed |
| WebView or host process is recreated, and the host loads the plugin again (cold start) | iOS and Android (on Android, memory pressure is the usual cause) | Restore saved state at startup, before the first render |
| WebView is left blank and the host never reloads it ([#16](https://github.com/even-realities/everything-evenhub/issues/16)) | Reported on iOS | Nothing: plugin code is not running. The host has to reload the WebView. Saved state is restored once it does |

| Resource | On background / lock |
|----------|----------------------|
| `bridge.setLocalStorage` data | Host-backed; read it back at startup. Writes can fail (`false`), so check them |
| Browser `localStorage` | Belongs to the WebView origin; a different dev URL, cleared data or a reset can lose it. Prefer the bridge storage |
| In-memory JS state | May be lost if the WebView or host process is recreated |
| Open WebSocket | May disconnect; check health and reconnect |
| `audioControl(true, …)` capture | May be interrupted; reopen on foreground with the same `AudioInputSource` |
| `startAppLocationUpdates(…)` | May be interrupted; subscribe again on foreground |

So the rule is: **persist anything important as it changes and check that the write worked, restore it at startup, and reopen streams once the page is ready and when the plugin comes back to the foreground.** The Beta Testing lock-screen check (lock the phone for 5 minutes, relaunch) exists to catch exactly these bugs.

## When to Use

Apply this skill when a plugin:
- Shows counters, scores, timers, or sequence numbers that advance over time
- Tracks a selected item, current page, or active mode
- Maintains a data buffer or history that should not reset
- Uses `audioControl`, `startAppLocationUpdates`, or a WebSocket that must be live after the user returns

## API Reference (SDK 0.0.16)

```typescript
import { waitForEvenAppBridge, OsEventTypeList, AudioInputSource, StartUpPageCreateResult } from '@evenrealities/even_hub_sdk'

const bridge = await waitForEvenAppBridge()

const saved = await bridge.setLocalStorage('appState', JSON.stringify(snapshot)) // Promise<boolean>: false = not written
const raw = await bridge.getLocalStorage('appState')                             // Promise<string> ('' if unset)

const page = await bridge.createStartUpPageContainer(container) // StartUpPageCreateResult: 0 success, 1 invalid, 2 oversize, 3 outOfMemory
const micOk = await bridge.audioControl(true, AudioInputSource.Glasses) // Promise<boolean>

bridge.onEvenHubEvent(event => {
  const type = event.sysEvent?.eventType
  if (type === OsEventTypeList.FOREGROUND_EXIT_EVENT) { /* persist now */ }
  if (type === OsEventTypeList.FOREGROUND_ENTER_EVENT) { /* re-arm streams */ }
})
```

**Rules:**
- Store a **plain JSON-serializable snapshot** (no class instances, functions, Maps, Sets, Dates)
- Persist **eagerly** (on every meaningful change, debounced): the plugin can be torn down without a usable exit event
- Also persist on `FOREGROUND_EXIT_EVENT` and on `document.visibilitychange` → `hidden` as backups
- Route all three through **one `save()` helper** that awaits `setLocalStorage`, checks the `boolean`, and reports a failed write (e.g. `console.warn`), so a developer can tell why an older snapshot was restored
- Restore **once at startup**, after `waitForEvenAppBridge()` and before rendering the first page, with `??` fallbacks for every field and a `try/catch` around `JSON.parse`
- Reopen the mic (and location) **only after `createStartUpPageContainer()` returns `StartUpPageCreateResult.success` (0)**. Check the `boolean` from `audioControl()` before treating capture as active
- Reopen `audioControl` / `startAppLocationUpdates` / sockets on `FOREGROUND_ENTER_EVENT` if the user had them on, and only if the page is ready

## Workflow

### Step 1 — Read the source

If `$ARGUMENTS` points to a file, read it directly. If it points to a directory, glob for `*.ts` and `*.tsx` files and read the most relevant ones (typically `main.ts`, `index.ts`, or the file containing `waitForEvenAppBridge`).

Check `package.json` for the installed SDK version and use only APIs it exports.

### Step 2 — Identify snapshot-worthy state

| Pattern | Example | Snapshot? |
|---------|---------|-----------|
| Primitive counter or timer | `let counter = 0` / `frameIndex++` | ✅ Yes |
| Selected index or active mode | `let selectedIdx = 0` / `let mode: 'A'\|'B' = 'A'` | ✅ Yes |
| Data buffer or history array | `const history: string[] = []` | ✅ Yes |
| Config set at startup | `let speed = 1` then later `speed = userChoice` | ✅ Yes |
| Whether a stream was active | `let micOn = false` | ✅ Yes — needed to re-arm on foreground |
| Derived / computed value | `const label = items[selectedIdx].name` | ❌ No — re-derive after restore |
| WebView lifecycle flag | `let isReady = false` | ❌ No — will re-initialize |
| Bridge / controller reference | `let bridge: EvenAppBridge` | ❌ No — not serializable |
| Ephemeral UI flag | `let isAnimating = false` | ❌ No — transient |

**Key heuristic**: a variable is snapshot-worthy if losing it on a cold start would make the plugin behave differently than if the phone had never gone to the background.

### Step 3 — Choose storage keys

Use one key per logical state group (typically 1–2 per plugin), e.g. `'appState'`, `'selection'`.

### Step 4 — Generate and insert the code

1. **Restore** right after `waitForEvenAppBridge()` and before the first page is built.
2. Add one `save(reason)` helper that awaits `setLocalStorage`, checks the result and reports `false` or a thrown error. Add a debounced `persist()` that calls `save('change')`, and call `persist()` wherever snapshot-worthy state changes.
3. Create the page and keep whether it succeeded (`result === StartUpPageCreateResult.success`). Reopen streams only when it did, through a helper that checks the `audioControl()` result.
4. In the existing `bridge.onEvenHubEvent` handler, call `save('foreground-exit')` on `FOREGROUND_EXIT_EVENT` and reopen streams on `FOREGROUND_ENTER_EVENT`. Do not create a second listener if one already exists.
5. Add a `visibilitychange` backup that calls `save('hidden')`.

### Step 5 — Verify correctness

- [ ] Only APIs exported by the installed SDK are imported (no `setBackgroundState` / `onBackgroundRestore` on 0.0.16)
- [ ] Restore runs once at startup with `try/catch` and `??` fallbacks
- [ ] The persisted value is a snapshot copy built from plain values
- [ ] Persist is called on every meaningful state change (debounced), on `FOREGROUND_EXIT_EVENT`, and on `visibilitychange` → `hidden`
- [ ] All three save paths go through one helper that checks the `setLocalStorage` result and reports a failed write
- [ ] Streams are reopened only after page creation returned `0`, and the `audioControl()` result is checked
- [ ] Streams that were active are reopened on `FOREGROUND_ENTER_EVENT` with the same `AudioInputSource`
- [ ] `npx tsc --noEmit` passes

## Complete Example

**Before** (loses state on a cold start; mic stays dead after return):

```typescript
import { waitForEvenAppBridge, OsEventTypeList, AudioInputSource } from '@evenrealities/even_hub_sdk'

let counter = 0
let lastEvent = ''
let micOn = false

const bridge = await waitForEvenAppBridge()
await bridge.createStartUpPageContainer(container)

setInterval(() => {
  counter++
  bridge.rebuildPageContainer(buildPage(counter))
}, 500)

bridge.onEvenHubEvent(event => {
  if (event.sysEvent) {
    lastEvent = `sys:${event.sysEvent.eventType ?? 0}`
  }
})
```

**After** (type-checks against SDK 0.0.16):

```typescript
import { waitForEvenAppBridge, OsEventTypeList, AudioInputSource, StartUpPageCreateResult } from '@evenrealities/even_hub_sdk'

let counter = 0
let lastEvent = ''
let micOn = false     // what the user chose; persisted
let micActive = false // whether capture is actually open; not persisted
let pageReady = false // not persisted

const STATE_KEY = 'appState'
const bridge = await waitForEvenAppBridge()

// Restore once at startup (the plugin may have started cold)
const raw = await bridge.getLocalStorage(STATE_KEY)
if (raw) {
  try {
    const s = JSON.parse(raw) as Partial<{ counter: number; lastEvent: string; micOn: boolean }>
    counter = s.counter ?? counter
    lastEvent = s.lastEvent ?? lastEvent
    micOn = s.micOn ?? micOn
  } catch { /* ignore corrupt state */ }
}

// One save path for every trigger; a failed write is reported, not dropped
const snapshot = () => JSON.stringify({ counter, lastEvent, micOn })
let saveTimer: ReturnType<typeof setTimeout> | undefined
async function save(reason: string): Promise<boolean> {
  clearTimeout(saveTimer)
  let ok = false
  try {
    ok = await bridge.setLocalStorage(STATE_KEY, snapshot())
  } catch (err) {
    console.warn(`[state] setLocalStorage threw on ${reason}:`, err)
  }
  if (!ok) console.warn(`[state] save failed on ${reason}; the next cold start restores the last successful snapshot`)
  return ok
}
function persist(): void {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => { void save('change') }, 250)
}

// Reopen the mic only once the page exists, and only count it as open if the host says so
async function openMic(): Promise<void> {
  if (!pageReady || !micOn || micActive) return
  micActive = await bridge.audioControl(true, AudioInputSource.Glasses)
  if (!micActive) console.warn('[mic] audioControl(true, Glasses) returned false; capture is not active')
}

const result = await bridge.createStartUpPageContainer(container)
pageReady = result === StartUpPageCreateResult.success
if (!pageReady) console.warn(`[page] createStartUpPageContainer returned ${result}; not reopening the mic`)
await openMic()

setInterval(() => {
  counter++
  persist()
  if (pageReady) void bridge.rebuildPageContainer(buildPage(counter))
}, 500)

bridge.onEvenHubEvent(async event => {
  const type = event.sysEvent?.eventType
  if (type === OsEventTypeList.FOREGROUND_EXIT_EVENT) {
    await save('foreground-exit')
  }
  if (type === OsEventTypeList.FOREGROUND_ENTER_EVENT) {
    // Capture may have been interrupted while backgrounded: reopen it if the user had it on
    micActive = false
    await openMic()
  }
  if (event.sysEvent) {
    lastEvent = `sys:${type ?? 0}`
    persist()
  }
})

// Backup for hosts that suspend without a foreground event
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void save('hidden')
})
```

## Common Mistakes

### Importing APIs the SDK doesn't export

```typescript
// ❌ Wrong on SDK 0.0.16 — TS2305: no exported member 'setBackgroundState'
import { setBackgroundState, onBackgroundRestore } from '@evenrealities/even_hub_sdk'

// ✅ Correct — use the storage API and lifecycle events that ship today
import { waitForEvenAppBridge, OsEventTypeList } from '@evenrealities/even_hub_sdk'
```

### Persisting only on exit

```typescript
// ❌ Risky — the WebView or host process can be recreated without a usable exit event
bridge.onEvenHubEvent(e => {
  if (e.sysEvent?.eventType === OsEventTypeList.FOREGROUND_EXIT_EVENT) void bridge.setLocalStorage(KEY, snapshot())
})

// ✅ Correct — persist on every change (debounced) and use exit as a backup
counter++
persist()
```

### Ignoring the result of a write

```typescript
// ❌ Wrong — setLocalStorage resolves false when nothing was written, and this hides it
void bridge.setLocalStorage(KEY, snapshot())

// ✅ Correct — every save path goes through one helper that checks and reports the result
if (!(await bridge.setLocalStorage(KEY, snapshot()))) console.warn(`[state] save failed`)
```

### Reopening the mic before the page exists

```typescript
// ❌ Wrong — a restored micOn reopens capture even if the page failed (e.g. 2 = oversize)
await bridge.createStartUpPageContainer(container)
if (micOn) await bridge.audioControl(true, AudioInputSource.Glasses)

// ✅ Correct — gate on success and check the audioControl result
const pageReady = (await bridge.createStartUpPageContainer(container)) === StartUpPageCreateResult.success
if (pageReady && micOn) micActive = await bridge.audioControl(true, AudioInputSource.Glasses)
```

### Storing a live reference or non-JSON values

```typescript
// ❌ Wrong — Map and Date do not survive a JSON round-trip
void bridge.setLocalStorage(KEY, JSON.stringify({ items: new Map([['a', 1]]), at: new Date() }))

// ✅ Correct — convert to plain types
void bridge.setLocalStorage(KEY, JSON.stringify({ items: Object.fromEntries(itemsMap), at: Date.now() }))
```

### Restoring without guards

```typescript
// ❌ Wrong — throws on corrupt data, or resets fields that are missing
const s = JSON.parse(await bridge.getLocalStorage(KEY))
counter = s.counter

// ✅ Correct — guard the parse and keep current values as fallbacks
try { const s = JSON.parse(raw); counter = s.counter ?? counter } catch { /* keep defaults */ }
```

### Forgetting to re-arm streams

```typescript
// ❌ Wrong — after background or lock, audio/location streams may be dead
// ✅ Correct — on FOREGROUND_ENTER_EVENT, if the page is ready, call audioControl(true, sameSource) / startAppLocationUpdates(...) again for streams the user had on, and check the result
```

## Task

Analyze the plugin code at `$ARGUMENTS`. Identify all snapshot-worthy state variables following the table above. Then insert the restore / persist / foreground handling at the correct locations using only APIs exported by the installed SDK. Report a summary of:
1. State variables identified and why they are snapshot-worthy
2. What was skipped and why
3. The key(s) chosen, the streams reopened (and what gates them), and the exact code inserted
