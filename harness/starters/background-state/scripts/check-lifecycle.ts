// Runs src/app.ts `start(bridge)` against a fake bridge and checks the lifecycle cases
// the background-state skill must handle. No device or simulator needed.
//
//   npm run check:lifecycle
//
// Exit code 0 only when every check passes. Against the untouched starter most checks fail,
// which is expected: that is the bug the skill is meant to fix.
import { type EvenAppBridge, type EvenHubEvent, OsEventTypeList } from '@evenrealities/even_hub_sdk'
import { start } from '../src/app'

type Call = { method: string; args: unknown[] }

interface FakeOptions {
  stored?: string // what getLocalStorage returns
  pageResult?: number // what createStartUpPageContainer returns (0 = success, 2 = oversize)
  writeResult?: boolean // what setLocalStorage returns
  audioResult?: boolean // what audioControl returns
}

const DEBOUNCE_WAIT_MS = 1500
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

function makeFake(opts: FakeOptions) {
  const calls: Call[] = []
  const store = new Map<string, string>()
  let handler: ((e: EvenHubEvent) => unknown) | undefined
  const rec = (method: string, args: unknown[]) => calls.push({ method, args })

  const bridge = {
    async getLocalStorage(key: string) {
      rec('getLocalStorage', [key])
      return opts.stored ?? ''
    },
    async setLocalStorage(key: string, value: string) {
      rec('setLocalStorage', [key, value])
      if (opts.writeResult ?? true) store.set(key, value)
      return opts.writeResult ?? true
    },
    async createStartUpPageContainer(c: unknown) {
      rec('createStartUpPageContainer', [c])
      return opts.pageResult ?? 0
    },
    async rebuildPageContainer(c: unknown) {
      rec('rebuildPageContainer', [c])
      return true
    },
    async textContainerUpgrade(c: unknown) {
      rec('textContainerUpgrade', [c])
      return true
    },
    async audioControl(isOpen: boolean, source?: unknown) {
      rec('audioControl', [isOpen, source])
      return opts.audioResult ?? true
    },
    async startAppLocationUpdates(o?: unknown) {
      rec('startAppLocationUpdates', [o])
      return true
    },
    async stopAppLocationUpdates() {
      rec('stopAppLocationUpdates', [])
      return true
    },
    onEvenHubEvent(cb: (e: EvenHubEvent) => unknown) {
      if (handler) rec('onEvenHubEvent:second-listener', [])
      handler = cb
      return () => { handler = undefined }
    },
  }

  const sys = async (eventType: OsEventTypeList) => {
    await handler?.({ sysEvent: { eventType } } as unknown as EvenHubEvent)
    await sleep(10)
  }

  return { bridge: bridge as unknown as EvenAppBridge, calls, store, sys }
}

// Minimal document stub so `visibilitychange` listeners can be registered and fired under Node.
function installDocument() {
  const listeners: Array<() => unknown> = []
  const doc = {
    visibilityState: 'visible' as 'visible' | 'hidden',
    addEventListener(type: string, cb: () => unknown) {
      if (type === 'visibilitychange') listeners.push(cb)
    },
    removeEventListener() {},
  }
  ;(globalThis as { document?: unknown }).document = doc
  return {
    async hide() {
      doc.visibilityState = 'hidden'
      for (const cb of listeners) await cb()
      await sleep(10)
    },
  }
}

// Capture console.warn / console.error so a failed write can be seen.
function captureWarnings() {
  const lines: string[] = []
  const warn = console.warn
  const error = console.error
  console.warn = (...a: unknown[]) => { lines.push(a.map(String).join(' ')) }
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(' ')) }
  return { lines, restore: () => { console.warn = warn; console.error = error } }
}

const results: Array<{ name: string; ok: boolean; detail?: string }> = []
function check(name: string, ok: boolean, detail?: string) {
  results.push({ name, ok, detail })
}

const micOpens = (calls: Call[]) => calls.filter(c => c.method === 'audioControl' && c.args[0] === true)
const writes = (calls: Call[]) => calls.filter(c => c.method === 'setLocalStorage')
const lastSnapshot = (calls: Call[]): Record<string, unknown> | undefined => {
  const w = writes(calls).at(-1)
  try { return w ? JSON.parse(String(w.args[1])) : undefined } catch { return undefined }
}

async function scenario(name: string, fn: () => Promise<void>) {
  try {
    await fn()
  } catch (err) {
    check(`${name}: runs without throwing`, false, String(err))
  }
  await sleep(DEBOUNCE_WAIT_MS) // let any pending debounced save settle before the next scenario
}

// 1. Cold start with saved state: taps restored, mic reopened after the page is ready.
await scenario('cold start', async () => {
  installDocument()
  const f = makeFake({ stored: JSON.stringify({ taps: 3, micOn: true }) })
  await start(f.bridge)
  const pageIdx = f.calls.findIndex(c => c.method === 'createStartUpPageContainer')
  const readIdx = f.calls.findIndex(c => c.method === 'getLocalStorage')
  const opens = micOpens(f.calls)
  check('cold start: storage is read before the first page is created', readIdx >= 0 && readIdx < pageIdx)
  check('cold start: mic reopened once, after page creation', opens.length === 1 && f.calls.indexOf(opens[0]) > pageIdx,
    `audioControl(true) calls: ${opens.length}`)
  check('cold start: mic reopened with AudioInputSource.Glasses', opens[0]?.args[1] === 'glasses')
  await f.sys(OsEventTypeList.CLICK_EVENT)
  await sleep(DEBOUNCE_WAIT_MS)
  const snap = lastSnapshot(f.calls)
  check('cold start: a tap after restore saves taps = 4', snap?.taps === 4, `last snapshot: ${JSON.stringify(snap)}`)
  check('only one onEvenHubEvent listener', !f.calls.some(c => c.method === 'onEvenHubEvent:second-listener'))
})

// 2. Cold start with micOn = true, but page creation fails (2 = oversize): mic must stay closed.
await scenario('page fails', async () => {
  installDocument()
  const w = captureWarnings()
  try {
    const f = makeFake({ stored: JSON.stringify({ taps: 3, micOn: true }), pageResult: 2 })
    await start(f.bridge)
    check('page fails: mic not opened at startup', micOpens(f.calls).length === 0,
      `audioControl(true) calls: ${micOpens(f.calls).length}`)
    await f.sys(OsEventTypeList.FOREGROUND_ENTER_EVENT)
    check('page fails: mic not opened on FOREGROUND_ENTER_EVENT', micOpens(f.calls).length === 0,
      `audioControl(true) calls: ${micOpens(f.calls).length}`)
  } finally {
    w.restore()
  }
})

// 3. Foreground re-entry with the mic on: capture is reopened.
await scenario('foreground enter', async () => {
  installDocument()
  const f = makeFake({ stored: JSON.stringify({ taps: 0, micOn: true }) })
  await start(f.bridge)
  const before = micOpens(f.calls).length
  await f.sys(OsEventTypeList.FOREGROUND_ENTER_EVENT)
  check('foreground enter: mic reopened when micOn was true', micOpens(f.calls).length === before + 1)
})

// 3b. audioControl(true) returns false: the failure is reported, and the next foreground entry tries again.
await scenario('mic fails', async () => {
  installDocument()
  const w = captureWarnings()
  try {
    const f = makeFake({ stored: JSON.stringify({ taps: 0, micOn: true }), audioResult: false })
    await start(f.bridge)
    check('mic fails: failed audioControl(true) is reported', micOpens(f.calls).length === 1 && w.lines.length > 0,
      `audioControl(true) calls: ${micOpens(f.calls).length}, warnings: ${w.lines.length}`)
    await f.sys(OsEventTypeList.FOREGROUND_ENTER_EVENT)
    check('mic fails: capture is not treated as active (retried on FOREGROUND_ENTER_EVENT)', micOpens(f.calls).length === 2)
  } finally {
    w.restore()
  }
})

// 4. Exit and hidden both save immediately.
await scenario('exit + hidden', async () => {
  const doc = installDocument()
  const f = makeFake({})
  await start(f.bridge)
  await sleep(DEBOUNCE_WAIT_MS)
  let n = writes(f.calls).length
  await f.sys(OsEventTypeList.FOREGROUND_EXIT_EVENT)
  check('FOREGROUND_EXIT_EVENT saves state', writes(f.calls).length > n)
  n = writes(f.calls).length
  await doc.hide()
  check('visibilitychange -> hidden saves state', writes(f.calls).length > n)
})

// 5. setLocalStorage returns false: every save path reports it.
await scenario('write fails', async () => {
  const doc = installDocument()
  const w = captureWarnings()
  try {
    const f = makeFake({ writeResult: false })
    await start(f.bridge)
    await f.sys(OsEventTypeList.CLICK_EVENT)
    await sleep(DEBOUNCE_WAIT_MS)
    const afterChange = w.lines.length
    check('write fails: failed save after a change is reported', writes(f.calls).length > 0 && afterChange > 0,
      `writes: ${writes(f.calls).length}, warnings: ${afterChange}`)
    await f.sys(OsEventTypeList.FOREGROUND_EXIT_EVENT)
    const afterExit = w.lines.length
    check('write fails: failed save on FOREGROUND_EXIT_EVENT is reported', afterExit > afterChange)
    await doc.hide()
    check('write fails: failed save on visibilitychange is reported', w.lines.length > afterExit)
  } finally {
    w.restore()
  }
})

// 6. Corrupt saved data does not break startup.
await scenario('corrupt state', async () => {
  installDocument()
  const f = makeFake({ stored: '{not json' })
  await start(f.bridge)
  check('corrupt state: startup still creates the page', f.calls.some(c => c.method === 'createStartUpPageContainer'))
})

let failed = 0
for (const r of results) {
  if (!r.ok) failed++
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${!r.ok && r.detail ? `  (${r.detail})` : ''}`)
}
console.log(`\n${results.length - failed}/${results.length} lifecycle checks passed`)
process.exit(failed ? 1 : 0)
