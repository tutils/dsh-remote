// Refresh the ssh2 runtime closure committed in node_modules/ (PUBLISH.md §3).
//
//   npm install --ignore-scripts     # materialize the dependency tree, never build native code
//   node scripts/bundle-runtime-deps.mjs
//   node scripts/verify-bundled-deps.mjs
//   git add node_modules && git commit -m "chore(bundle): refresh ssh2 runtime closure"
//
// A git install ships the tree as-is (pnpm skips registry installs for
// `bundleDependencies`), so these five directories are tracked in git. Copy
// back only what the plugin loads at runtime: ssh2's test/ and examples/ and
// the optional native packages (cpu-features, nan, buildcheck) stay out — ssh2
// requires cpu-features inside try/catch and falls back to pure JS, and test
// fixtures include SSH keys that do not belong in this repository.
import { cpSync, existsSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const target = path.join(root, 'node_modules')

/** Keep in sync with scripts/verify-bundled-deps.mjs. */
const RUNTIME_CLOSURE = ['ssh2', 'asn1', 'bcrypt-pbkdf', 'safer-buffer', 'tweetnacl']
const SKIP_DIRS = new Set(['test', 'tests', 'examples', 'deps', 'node_modules', '.github', '.git', 'coverage', 'bench', 'benchmark'])

const require = createRequire(pathToFileURL(path.join(root, 'package.json')))
const keep = (source) => {
  const base = path.basename(source)
  if (SKIP_DIRS.has(base)) return false
  if (base.startsWith('.')) return false
  if (/\.node$/i.test(base)) return false
  return true
}

function countFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).reduce((total, entry) => {
    const abs = path.join(dir, entry.name)
    return total + (entry.isDirectory() ? countFiles(abs) : 1)
  }, 0)
}

if (!existsSync(path.join(target, 'ssh2'))) {
  console.error(`  x ${path.join(target, 'ssh2')} is missing: run "npm install --ignore-scripts" first`)
  process.exit(1)
}

// The installed packages are usually the very directories being replaced, so
// stage the pruned copies first and only then swap them in.
const staging = path.join(target, '.bundle-staging')
rmSync(staging, { recursive: true, force: true })
const staged = []
for (const name of RUNTIME_CLOSURE) {
  const source = path.dirname(require.resolve(`${name}/package.json`))
  const copy = path.join(staging, name)
  cpSync(source, copy, { recursive: true, filter: keep })
  staged.push([name, copy, countFiles(copy)])
}

let total = 0
for (const [name, copy, files] of staged) {
  const destination = path.join(target, name)
  rmSync(destination, { recursive: true, force: true })
  renameSync(copy, destination)
  total += files
  console.log(`  . ${name}: ${files} runtime file(s)`)
}
rmSync(staging, { recursive: true, force: true })
console.log(`\n  ${total} runtime file(s) written under node_modules/ (commit these ${RUNTIME_CLOSURE.length} directories)`)
