// Verify the ssh2 runtime closure that git installs depend on.
//
// `dsh plugin --profile web add github:<owner>/<repo>` installs from a git
// pack. pnpm never runs a registry install for `bundleDependencies`, so the
// node_modules/ committed in this repository IS the plugin's runtime dependency
// tree: whatever git does not track is simply absent at load time. When it is
// absent, lib/pool.js dies with ERR_MODULE_NOT_FOUND while the install itself
// looks successful — the exact #57-class failure this guard catches.
//
// Run: node scripts/verify-bundled-deps.mjs   (or: npm run verify:bundle)
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * ssh2's pure-JS runtime closure (PUBLISH.md §3).
 *
 * No native packages: ssh2 requires cpu-features inside try/catch and only
 * needs nan/buildcheck to build the optional binding, so the JS fallback runs
 * without them. Keep in sync with scripts/bundle-runtime-deps.mjs.
 */
const RUNTIME_CLOSURE = ['ssh2', 'asn1', 'bcrypt-pbkdf', 'safer-buffer', 'tweetnacl']
/** Directory names that must never be committed for a bundled package. */
const FORBIDDEN_SEGMENTS = new Set(['test', 'tests', 'examples', 'deps'])

const failures = []
const fail = (message) => {
  failures.push(message)
  console.log(`  x ${message}`)
}
const pass = (message) => console.log(`  . ${message}`)

const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const bundled = Array.isArray(manifest.bundleDependencies) ? manifest.bundleDependencies : []
if (!bundled.includes('ssh2')) fail('package.json must keep ssh2 in "bundleDependencies"')

/** Paths git would ship in a clone; null when git or the checkout is absent. */
function trackedFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--', 'node_modules'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 8 << 20,
    })
    return out.split('\0').filter(Boolean)
  } catch {
    return null
  }
}

const tracked = trackedFiles()
if (tracked === null) {
  console.log('  - git checkout unavailable: skipping the tracked-file half of this check')
} else if (tracked.length === 0) {
  fail('no tracked files under node_modules: a git install would ship no runtime dependencies')
} else {
  const seen = new Map(RUNTIME_CLOSURE.map((name) => [name, 0]))
  for (const file of tracked) {
    const [base, name] = file.split('/')
    if (base !== 'node_modules' || name === undefined) {
      fail(`unexpected tracked path outside a package: ${file}`)
      continue
    }
    if (!seen.has(name)) {
      fail(`${name} is tracked in node_modules but is not part of the runtime closure`)
      continue
    }
    seen.set(name, seen.get(name) + 1)
    if (file.split('/').some((segment) => FORBIDDEN_SEGMENTS.has(segment))) {
      fail(`${file} is a development file; the committed closure ships runtime files only`)
    }
    if (/\.node$/i.test(file)) fail(`${file} is a native build artifact; it must stay out of git`)
  }
  for (const [name, count] of seen) {
    if (count === 0) fail(`node_modules/${name} has no tracked files: the closure is incomplete in git`)
    else pass(`${name}: ${count} tracked file(s)`)
  }
  pass(`${tracked.length} tracked bundled file(s)`)
}

const require = createRequire(pathToFileURL(path.join(root, 'lib', 'pool.js')))
for (const name of RUNTIME_CLOSURE) {
  const dir = path.join(root, 'node_modules', name)
  if (!existsSync(path.join(dir, 'package.json'))) {
    fail(`node_modules/${name} is missing on disk (run: npm install --ignore-scripts)`)
    continue
  }
  try {
    require.resolve(name)
  } catch (error) {
    fail(`${name} does not resolve from lib/pool.js: ${error.code ?? error.message}`)
  }
}

try {
  const ssh2 = require('ssh2')
  if (typeof ssh2?.Client !== 'function') fail('ssh2 loaded but exports no Client constructor')
  else pass(`ssh2 loads from lib/pool.js (client ${readFileSync(path.join(root, 'node_modules/ssh2/package.json'), 'utf8').match(/"version":\s*"([^"]+)"/)?.[1] ?? 'unknown'})`)
} catch (error) {
  fail(`importing ssh2 failed: ${error.code ?? error.message}`)
}

if (failures.length > 0) {
  console.log(`\n  ${failures.length} bundled-dependency problem(s). GitHub installs would break; see PUBLISH.md §3.`)
  process.exitCode = 1
} else {
  console.log('\n  bundled ssh2 runtime closure is complete and committable')
}
