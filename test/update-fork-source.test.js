// The fork's own update source (lib/update.js).
//
// This package is a fork of dsh-remote, so its auto-update must follow
// tutils/dsh-remote's `main` and never the npm registry: a registry release is
// upstream and would replace the fork wholesale — that is exactly how the
// removed sidebar dot came back once. These tests pin the probe, the archive
// layout (codeload nests everything under <repo>-<sha>/, npm under package/)
// and every refusal path that protects an existing install.
//
// The probe is deliberately API-free: raw.githubusercontent.com serves the
// branch's package.json and codeload.github.com serves the archive, because the
// GitHub API's 60-requests-per-IP budget is exhausted by shared NATs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { applyUpdate, fetchLatestVersion, forkTarballUrl } from '../lib/update.js'

// ── fabricated codeload archive (POSIX ustar, regular files only) ─────────

function tarHeader(name, size) {
  const h = Buffer.alloc(512)
  h.write(name, 0, 100, 'utf8')
  h.write('000644 \0', 100, 8, 'ascii')
  h.write('000000 \0', 108, 8, 'ascii')
  h.write('000000 \0', 116, 8, 'ascii')
  h.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
  h.write('00000000000\0', 136, 12, 'ascii')
  h.write('        ', 148, 8, 'ascii')
  h.write('0', 156, 1, 'ascii')
  h.write('ustar\0', 257, 6, 'ascii')
  h.write('00', 263, 2, 'ascii')
  let sum = 0
  for (const b of h) sum += b
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return h
}

/** A branch archive: `https://codeload.github.com/<repo>/tar.gz/refs/heads/main`. */
function makeArchive(files, prefix) {
  const chunks = []
  for (const [rel, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    chunks.push(tarHeader(prefix + rel, data.length), data)
    const pad = Math.ceil(data.length / 512) * 512 - data.length
    if (pad) chunks.push(Buffer.alloc(pad))
  }
  chunks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(chunks))
}

const SHA = 'b'.repeat(40)
const PREFIX = 'tutils-dsh-remote-' + SHA + '/'
const RAW_MANIFEST = 'https://raw.githubusercontent.com/tutils/dsh-remote/main/package.json'
const NEW_INDEX = '// NEW INDEX\n' + 'x'.repeat(180) + '\n'
const NEW_FILES = {
  'lib/index.js': NEW_INDEX,
  'lib/client.js': '// NEW CLIENT\n' + 'y'.repeat(180) + '\n',
  'package.json': JSON.stringify({ name: 'dsh-remote', version: '0.2.0' }, null, 2),
}

/** Temp install seeded with an older version of the package. */
function makeInstall(version = '0.1.0') {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-remote-fork-'))
  mkdirSync(path.join(dir, 'lib'), { recursive: true })
  writeFileSync(path.join(dir, 'lib', 'index.js'), 'OLD INDEX')
  writeFileSync(path.join(dir, 'lib', 'client.js'), 'OLD CLIENT')
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'dsh-remote', version }, null, 2))
  return dir
}

/** A fetch stand-in for the two fork endpoints; records every URL. */
function makeForkFetch({ tarball = makeArchive(NEW_FILES, PREFIX), manifestStatus, manifestVersion } = {}) {
  const calls = []
  const fetchImpl = async (url) => {
    const u = String(url)
    calls.push(u)
    if (u === RAW_MANIFEST) {
      if (manifestStatus) return { ok: false, status: manifestStatus }
      return { ok: true, status: 200, json: async () => ({ version: manifestVersion === undefined ? '0.2.0' : manifestVersion }) }
    }
    if (u === forkTarballUrl()) {
      return { ok: true, status: 200, arrayBuffer: async () => tarball }
    }
    return { ok: false, status: 404 }
  }
  return { fetchImpl, calls }
}

// ── probe ────────────────────────────────────────────────────────────────

test('the probe reads this fork\'s main and never the npm registry or GitHub API', async () => {
  const { fetchImpl, calls } = makeForkFetch()
  const result = await fetchLatestVersion(100, { fetchImpl })
  assert.deepEqual(result, { version: '0.2.0', url: forkTarballUrl(), source: 'github' })
  assert.equal(forkTarballUrl(), 'https://codeload.github.com/tutils/dsh-remote/tar.gz/refs/heads/main')
  assert.deepEqual(calls, [RAW_MANIFEST])
  assert.ok(calls.every((u) => !u.includes('registry.npmjs.org')), 'the registry must never be asked')
  assert.ok(calls.every((u) => !u.includes('api.github.com')), 'the rate-limited API must not be used')
})

test('the probe names rate limiting instead of a vague network error', async () => {
  for (const status of [403, 429]) {
    const { fetchImpl } = makeForkFetch({ manifestStatus: status })
    const r = await fetchLatestVersion(100, { fetchImpl })
    assert.equal(r.reason, 'rate-limited')
    assert.equal(r.status, status)
    assert.match(r.error, /403|429/)
    assert.equal(r.version, undefined)
  }
})

test('the probe distinguishes HTTP failures, malformed payloads and network errors', async () => {
  const http = await fetchLatestVersion(100, { fetchImpl: makeForkFetch({ manifestStatus: 503 }).fetchImpl })
  assert.equal(http.reason, 'http')
  assert.match(http.error, /503/)

  const noVersion = await fetchLatestVersion(100, { fetchImpl: makeForkFetch({ manifestVersion: 'next' }).fetchImpl })
  assert.equal(noVersion.reason, 'malformed')

  const offline = await fetchLatestVersion(100, { fetchImpl: async () => { throw new Error('ENOTFOUND') } })
  assert.equal(offline.reason, 'network')

  const aborted = await fetchLatestVersion(100, { fetchImpl: async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e } })
  assert.equal(aborted.reason, 'timeout')
})

test('a prerelease in the fork manifest is not offered to the stable updater', async () => {
  const r = await fetchLatestVersion(100, { fetchImpl: makeForkFetch({ manifestVersion: '2.3.0-rc.1' }).fetchImpl })
  assert.equal(r.reason, 'malformed')
  assert.equal(r.version, undefined)
})

// ── apply ────────────────────────────────────────────────────────────────

test('source "fork" probes main and installs that branch archive', async () => {
  const dir = makeInstall()
  try {
    const { fetchImpl, calls } = makeForkFetch()
    const result = await applyUpdate('0.2.0', { dir, fetchImpl, source: 'fork' })
    assert.equal(result.ok, true)
    assert.equal(result.to, '0.2.0')
    assert.equal(readFileSync(path.join(dir, 'lib', 'index.js'), 'utf8'), NEW_INDEX)
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '0.2.0')
    // Probe the branch manifest, then download that branch's archive.
    assert.deepEqual(calls, [RAW_MANIFEST, forkTarballUrl()])
    assert.ok(calls.every((u) => !u.includes('registry.npmjs.org')))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('an explicit source URL skips the probe entirely', async () => {
  const dir = makeInstall()
  try {
    const { fetchImpl, calls } = makeForkFetch()
    const result = await applyUpdate('0.2.0', { dir, fetchImpl, source: { url: forkTarballUrl() } })
    assert.equal(result.ok, true)
    assert.deepEqual(calls, [forkTarballUrl()])
    assert.equal(readFileSync(path.join(dir, 'lib', 'index.js'), 'utf8'), NEW_INDEX)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a non-HTTPS source is refused before anything is downloaded', async () => {
  const dir = makeInstall()
  try {
    let fetched = false
    await assert.rejects(
      () => applyUpdate('0.2.0', { dir, source: { url: 'http://example.com/x.tgz' }, fetchImpl: async () => { fetched = true } }),
      /invalid update source/,
    )
    assert.equal(fetched, false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a probe failure aborts the install untouched', async () => {
  const dir = makeInstall()
  try {
    const { fetchImpl, calls } = makeForkFetch({ manifestStatus: 500 })
    await assert.rejects(() => applyUpdate('0.2.0', { dir, fetchImpl, source: 'fork' }), /GitHub 返回 HTTP 500/)
    assert.equal(readFileSync(path.join(dir, 'lib', 'index.js'), 'utf8'), 'OLD INDEX')
    assert.equal(calls.length, 1, 'no archive may be downloaded after a failed probe')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the archive version must match the version being installed', async () => {
  const dir = makeInstall()
  try {
    const wrong = makeArchive({ ...NEW_FILES, 'package.json': JSON.stringify({ version: '0.3.0' }) }, PREFIX)
    const { fetchImpl } = makeForkFetch({ tarball: wrong })
    await assert.rejects(() => applyUpdate('0.2.0', { dir, fetchImpl, source: 'fork' }), /version mismatch/)
    assert.equal(readFileSync(path.join(dir, 'lib', 'index.js'), 'utf8'), 'OLD INDEX')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('an unsafe path in the archive is refused', async () => {
  const dir = makeInstall()
  try {
    const evil = makeArchive({ ...NEW_FILES, 'lib/../evil.js': 'x' }, PREFIX)
    const { fetchImpl } = makeForkFetch({ tarball: evil })
    await assert.rejects(() => applyUpdate('0.2.0', { dir, fetchImpl, source: 'fork' }), /unsafe tarball path/)
    assert.equal(readFileSync(path.join(dir, 'lib', 'index.js'), 'utf8'), 'OLD INDEX')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a commit archive that does not nest under a directory still installs', async () => {
  const dir = makeInstall()
  try {
    const flat = makeArchive(NEW_FILES, '')
    const { fetchImpl } = makeForkFetch({ tarball: flat })
    await applyUpdate('0.2.0', { dir, fetchImpl, source: 'fork' })
    assert.equal(readFileSync(path.join(dir, 'lib', 'index.js'), 'utf8'), NEW_INDEX)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a nested node_modules package.json never becomes the archive root', async () => {
  // The committed ssh2 closure puts node_modules/*/package.json into the
  // archive; picking one of those as the root would strip nothing and extract
  // no files at all (measured against the real codeload archive).
  const dir = makeInstall()
  try {
    const archive = makeArchive({
      'node_modules/ssh2/package.json': JSON.stringify({ name: 'ssh2', version: '1.17.0' }),
      ...NEW_FILES,
    }, PREFIX)
    const { fetchImpl } = makeForkFetch({ tarball: archive })
    await applyUpdate('0.2.0', { dir, fetchImpl, source: 'fork' })
    assert.equal(readFileSync(path.join(dir, 'lib', 'index.js'), 'utf8'), NEW_INDEX)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
