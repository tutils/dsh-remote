// Issue #49 — the sidebar's remote-session badge, client half.
//
// "It is impossible to tell whether a Session is local or remote, and against
// which host" (the issue). The answer is the row's HOVER card plus the
// conversation-header chip; the row's LEADING seat is left to the framework, so
// a finished remote row shows no extra dot (the plugin used to paint one there,
// which read as a second status light). Matching is driven by the session's OWN
// cwd against the mirror registry the host serves at GET /dsh-remote/bindings.
//
// What this file pins (the whole feature is a client-side decision, so the
// negative controls matter as much as the positive one):
//   • a cwd inside a mirror  → a hover card naming that mirror's host;
//   • a cwd outside every mirror (a plain LOCAL session) → NOTHING;
//   • a blank session (no cwd) → NOTHING, even if a mirror exists;
//   • separator-aware containment: `/a/mirror-2` must not match `/a/mirror`;
//   • the deepest mirror wins when one mirror nests inside another;
//   • `user@host` with the port only when it is non-default;
//   • a local session never borrows a neighbour's badge;
//   • the row leading seat is NEVER claimed, so no row grows a second dot.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { fakeTimers } from './harness/fake-timers.js'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const LEADING = 'sidebar.session.row.leading'
const HOVER = 'sidebar.session.row.hover:dsh-remote-remote-host'
const CHIP = 'conversation.session.header.utilities:dsh-remote-remote-chip'

/** Load the classic bundle; every HTTPS request is answered from `responses`. */
function loadClient(responses = {}, fetchImpl) {
  let plugin = null
  const requests = []
  const effects = []
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    // Real `useState` CALLS a function initializer (see the same note in
    // client-lifecycle.test.js): returning the function would hand components a
    // thunk instead of the value and silently falsify any lazy-init test.
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: (fn) => { effects.push(fn) },
    useRef: (v) => ({ current: v }),
    useMemo: (fn) => fn(),
  }
  const store = new Map()
  const timers = fakeTimers()
  vm.runInNewContext(source, {
    window: {
      location: { protocol: 'https:', href: 'http://127.0.0.1:3080/' },
      localStorage: {
        get length() { return store.size },
        key(i) { return [...store.keys()][i] ?? null },
        getItem(k) { return store.has(k) ? store.get(k) : null },
        setItem(k, v) { store.set(k, String(v)) },
        removeItem(k) { store.delete(k) },
      },
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
      __ModuleLoader__: { load({ factory }) { plugin = factory((name) => {
        if (name === 'react') return React
        throw new Error('unexpected require: ' + name)
      }) } },
    },
    navigator: { languages: ['en'], platform: 'Win32' },
    URL,
    console,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    fetch: fetchImpl ?? (async (url) => {
      requests.push(url)
      const body = responses[url] ?? {}
      return { ok: true, json: async () => body }
    }),
  }, { filename: 'lib/client.js' })
  assert.ok(plugin, 'the bundle registers through the module loader')
  return { plugin, requests, effects, runEffects: () => effects.forEach((fn) => fn()) }
}

/** A host with the slots this feature needs, recording every registration. */
function createHost(seats) {
  const registrations = new Map()
  const available = new Set(seats)
  const dictionaries = new Map()
  const cleanups = []
  const ctx = {
    get(name) {
      if (name === 'slots') {
        return {
          inject: (slot, callback) => {
            if (!available.has(slot)) return () => {}
            const cleanup = callback()
            cleanups.push(cleanup)
            return cleanup
          },
          register: (meta, render) => {
            // Same identity rule the real registry uses: a keyed entry is keyed
            // by that key, an unkeyed list entry by its own `id`.
            const identity = meta.key !== undefined ? meta.key : meta.id
            const key = meta.name + ':' + identity
            registrations.set(key, { meta, render })
            return () => registrations.delete(key)
          },
        }
      }
      if (name === 'locale') return { register: (ns, d) => { dictionaries.set(ns, d); return () => {} }, bind: () => (k) => k }
      return undefined
    },
    effect: (fn) => { const d = fn(); cleanups.push(d); return d },
    inject: (names, cb) => { if (names.every((n) => ctx.get(n) !== undefined)) cb(ctx) },
    dispose: () => cleanups.splice(0).reverse().forEach((c) => { try { c && c() } catch {} }),
  }
  return { ctx, registrations, dictionaries }
}

const MIRROR_ROOT = 'C:\\Users\\me\\.dsh\\remote-workspaces'
const MIRRORS = [
  { dir: MIRROR_ROOT + '\\10.0.0.1-lucas-22\\proj', host: '10.0.0.1', port: 22, username: 'lucas', remotePath: '/home/lucas/proj', name: 'linuxbox' },
  { dir: MIRROR_ROOT + '\\10.0.0.9-root-2222\\srv', host: '10.0.0.9', port: 2222, username: 'root', remotePath: '/srv/data', name: '' },
  { dir: MIRROR_ROOT + '\\10.0.0.1-lucas-22\\proj-1a2b3c', host: '10.0.0.1', port: 22, username: 'lucas', remotePath: '/home/lucas/other/proj', name: 'linuxbox' },
]
const SEATS = [LEADING, 'sidebar.session.row.hover', 'conversation.session.header.utilities']

/**
 * Mount the client with a session table and return a `render` helper for one
 * seat. `sessions` maps a session id to its cwd.
 *
 * Mounting FLUSHES the shared registry effect before returning: the request is
 * issued from the effect of a mounted seat, so a harness that only ran the
 * plugin's apply-time effects would never fetch at all — and every positive
 * case would silently test the empty-registry branch.
 */
async function mount(sessions, mirrors = MIRRORS, fetchImpl) {
  const client = loadClient(fetchImpl ? {} : { '/dsh-remote/bindings': { mirrors } }, fetchImpl)
  const host = createHost(SEATS)
  client.plugin.apply(host.ctx)
  const useSessions = (selector) => selector({ byId: Object.fromEntries(Object.entries(sessions).map(([id, cwd]) => [id, { id, cwd }])) })
  const render = (key, sessionId) => {
    const entry = host.registrations.get(key)
    assert.ok(entry, `seat ${key} must be occupied`)
    return entry.render({ sessionId, useSessions })
  }
  // Render once to register the effect, flush it, let the fetch land, then
  // render again — the second render is what sees the loaded registry.
  render(HOVER, Object.keys(sessions)[0])
  client.runEffects()
  await new Promise((resolve) => setImmediate(resolve))
  return { ...client, host, render }
}

// Convenience for the majority of tests, which mount once and assert.
const mounted = async (sessions, mirrors) => (await mount(sessions, mirrors)).render

// The sandbox React stub keeps children on the node itself (`{ type, props,
// children }`), which is where this walker must look — reading props.children
// silently yields '' and would make a text assertion unfalsifiable.
const text = (tree) => {
  if (tree == null || tree === false) return ''
  if (Array.isArray(tree)) return tree.map(text).join('')
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (typeof tree !== 'object') return ''
  return text(tree.children)
}

test('a remote session explains itself on hover, naming host and remote path', async () => {
  const cwd = MIRROR_ROOT + '\\10.0.0.1-lucas-22\\proj\\src'
  const { render, requests } = await mount({ s1: cwd }, MIRRORS)
  const hover = render(HOVER, 's1')
  assert.ok(hover, 'a session inside a mirror must explain itself on hover')
  assert.equal(hover.props['data-dsh-remote-hover'], '')
  // Address + the saved machine's friendly name, plus the remote path it works on.
  const body = text(hover)
  assert.match(body, /lucas@10\.0\.0\.1 · linuxbox/)
  assert.match(body, /\/home\/lucas\/proj/)
  // …and it is the ONE registry request the whole sidebar costs.
  assert.deepEqual(requests, ['/dsh-remote/bindings'])
})

test('a non-22 port is part of the target', async () => {
  const cwd = MIRROR_ROOT + '\\10.0.0.9-root-2222\\srv\\data'
  const render = await mounted({ s1: cwd })
  assert.match(text(render(HOVER, 's1')), /root@10\.0\.0\.9:2222/)
})

test('a local session renders NOTHING (negative control)', async () => {
  const render = await mounted({ s1: 'C:\\Users\\me\\projects\\repo' })
  assert.equal(render(HOVER, 's1'), null, 'a plain local session must not be badged')
  assert.equal(render(CHIP, 's1'), null, 'and it gets no header chip either')
})

test('a blank session with no cwd renders NOTHING', async () => {
  const render = await mounted({ s1: undefined })
  assert.equal(render(HOVER, 's1'), null, 'a blank New Session has no workspace and no badge')
})

test('an unknown session id renders NOTHING rather than borrowing a neighbour', async () => {
  const cwd = MIRROR_ROOT + '\\10.0.0.1-lucas-22\\proj'
  const render = await mounted({ s1: cwd, s2: 'C:\\local' })
  assert.equal(render(HOVER, 's-other'), null)
  assert.ok(render(HOVER, 's1'), 'the real remote row still badges')
  assert.equal(render(HOVER, 's2'), null, 'the local row beside it stays unbadged')
})

test('containment is separator-aware: a sibling prefix is not inside the mirror', async () => {
  // `/a/mirror` must not swallow `/a/mirror-2` (the binding.js trap).
  const dir = MIRROR_ROOT + '\\10.0.0.1-lucas-22\\proj'
  const render = await mounted({
    inside: dir + '\\x',
    exact: dir,
    sibling: dir + '-2',
    neighbour: MIRROR_ROOT + '\\10.0.0.1-lucas-22\\professional',
  })
  assert.ok(render(HOVER, 'inside'), 'a descendant of the mirror is remote')
  assert.ok(render(HOVER, 'exact'), 'the mirror dir itself is remote')
  assert.equal(render(HOVER, 'sibling'), null, '`proj-2` is not inside `proj`')
  assert.equal(render(HOVER, 'neighbour'), null, '`professional` is not inside `proj`')
})

test('the deepest matching mirror wins', async () => {
  const outer = MIRROR_ROOT + '\\10.0.0.1-lucas-22\\proj'
  const inner = outer + '\\nested'
  const render = await mounted({ s1: inner + '\\file' }, [
    { dir: outer, host: 'outer.example', port: 22, username: 'a', remotePath: '/outer', name: '' },
    { dir: inner, host: 'inner.example', port: 22, username: 'b', remotePath: '/inner', name: '' },
  ])
  assert.match(text(render(HOVER, 's1')), /b@inner\.example/)
})

test('a saved machine that is NOT mirrored never badges a session', async () => {
  // The registry lists saved machines; /bindings deliberately lists MIRRORS.
  // An empty mirror list therefore means no badges, whatever is "current".
  const render = await mounted({ s1: 'C:\\Users\\me\\projects' }, [])
  assert.equal(render(HOVER, 's1'), null)
})

test('the conversation header chip shows the host only for a remote session', async () => {
  const cwd = MIRROR_ROOT + '\\10.0.0.9-root-2222\\srv'
  const render = await mounted({ s1: cwd, s2: 'C:\\local' })
  const chip = render(CHIP, 's1')
  assert.ok(chip, 'a remote session shows its host in the header')
  assert.equal(chip.props['data-dsh-remote-chip'], '')
  assert.equal(text(chip), 'root@10.0.0.9:2222')
  assert.equal(render(CHIP, 's2'), null, 'a local session shows no chip')
})

test('a failed registry read degrades to no badge, never to a wrong one', async () => {
  const { render } = await mount(
    { s1: MIRROR_ROOT + '\\10.0.0.1-lucas-22\\proj' },
    [],
    async () => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) }),
  )
  assert.equal(render(HOVER, 's1'), null, 'without a registry the badge is absent — not defaulted to some host')
  assert.equal(render(CHIP, 's1'), null)
})

test('the row leading seat is never claimed: a finished row grows no second dot', () => {
  const client = loadClient({ '/dsh-remote/bindings': { mirrors: MIRRORS } })
  const host = createHost(SEATS)
  client.plugin.apply(host.ctx)
  const claimed = [...host.registrations.keys()]
  assert.ok(claimed.includes(HOVER), 'the hover card is still registered')
  assert.ok(claimed.includes(CHIP), 'the header chip is still registered')
  assert.deepEqual(claimed.filter((key) => key.startsWith(LEADING + ':')), [],
    'no registration may occupy the row leading seat (the old colored dot lived there)')
})

test('a composition exposing ONLY the leading seat registers nothing and still loads', () => {
  const client = loadClient()
  const host = createHost([LEADING])
  client.plugin.apply(host.ctx)
  assert.equal(host.registrations.size, 0, 'the leading seat alone must not be claimed')
})

test('a composition without those seats still loads (inject, never assume)', () => {
  const client = loadClient()
  const host = createHost([]) // a replacement sidebar declares none of them
  client.plugin.apply(host.ctx)
  assert.equal(host.registrations.size, 0, 'no seat, no registration, no crash')
})
