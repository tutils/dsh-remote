// DSH 插件兼容性闸门。
//
// evaluatePluginCompatibility() 优先读取 engines.dsh；缺失时才逐一检查
// @deepseek-ai/dsh* peers，并始终使用 includePrerelease:true。普通 npm peer
// 解析则使用默认 semver 规则，所以范围必须同时通过这两种真实规则。
//
// 兼容策略（本 fork）：覆盖从 0.1.0-rc.6 到 0.3.x 的全部版本（含各自的
// alpha/rc），并接受上游已验证的 0.4.0 预发布（0.4.0-alpha.1..alpha.3、
// 0.4.0-rc.1）——当前 DSH 运行时就是 0.4.0-rc.1。未验证的 0.4.0 预发布与
// 0.4.0 及之后的版本不承诺。
//
// 上界写 `<0.4.0-0` 而不是 `<0.4.0`：前者把 0.4.0 的所有 prerelease（0.4.0-0、
// 0.4.0-alpha.1 ……）挡在外面，后者在 includePrerelease 规则下会放进它们；已
// 验证的 0.4.0 预发布因此逐个列出。
//
// 跨线开区间同时保留既有 0.1/0.2 用户：0.x caret 会锁住一个 minor 线。
// Cordis 不参与 DSH gate，但仍参与 npm peer 解析；其 alpha 范围与稳定 caret
// 取并集，避免 npm 为插件和 alpha.4 宿主选出互相冲突的 Cordis 版本。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(path.join(here, '..', 'package.json'), 'utf8'))
const verifiedPrereleases = ['0.2.3-alpha.4', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5', '0.4.0-alpha.1', '0.4.0-alpha.2', '0.4.0-alpha.3', '0.4.0-rc.1']
const verified040 = ['0.4.0-alpha.1', '0.4.0-alpha.2', '0.4.0-alpha.3', '0.4.0-rc.1']

// semver 只作为 devDependency 存在；装不到就跳过（不让 CI 因缺依赖而红）。
let semver
try {
  semver = createRequire(import.meta.url)('semver')
} catch {
  semver = undefined
}

/** 兼容窗口的排他上界：0.4.0 的第一枚 prerelease 及其后所有版本都不承诺。 */
const CAP = '<0.4.0-0'

/** DSH 兼容性检查真正会看的 peer 名字。 */
function isDshPeer(name) {
  return name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')
}

/** 本仓库声明的 DSH peer 列表。 */
function dshPeers() {
  return Object.entries(pkg.peerDependencies ?? {}).filter(([name]) => isDshPeer(name))
}

test('every DSH peer uses a cross-line range, never a single-line caret', () => {
  // 这是本文件最重要的一条：caret 在 0.x 上锁小版本线，必然打死另一条线。
  const offenders = dshPeers()
    .filter(([, range]) => String(range).trim().startsWith('^'))
    .map(([name, range]) => `${name}: ${range}`)
  assert.deepEqual(
    offenders,
    [],
    `DSH peer ranges must not use a caret (it locks to one 0.x minor line and drops the other):\n  ${offenders.join('\n  ')}`,
  )
})

test('DSH peers cover every line before 0.4.0 plus only the verified 0.4 prereleases', () => {
  for (const [name, range] of dshPeers()) {
    const text = String(range).trim()
    const parts = text.split('||').map((part) => part.trim())
    assert.match(parts[0], /^>=0\.1\.(?:0-rc\.6|2-rc\.1) <0\.4\.0-0$/, `${name} must start with a cross-line range capped at ${CAP} (${text})`)
    assert.deepEqual(parts.slice(1), verified040, `${name} must enumerate exactly the verified 0.4 prereleases (${text})`)
  }
})

test('the loader rule admits every DSH version before 0.4.0 and the verified 0.4 prereleases', () => {
  if (!semver) return
  // 三条线全部覆盖，不再逐个枚举：0.1 存量安装、0.2 现役、0.3 的 alpha/rc 与
  // 未知的后续 0.3.x 补丁版本都必须在 DSH 的 includePrerelease 规则下被接受。
  // 每条 peer 保留自己的历史下界（client 侧为 0.1.2-rc.1），低于下界的版本由
  // 该 peer 自身负责排除。
  const versions = [
    '0.1.0-rc.6', '0.1.2-rc.1', '0.1.5-rc.2', '0.1.7-rc.2',
    '0.2.0-rc.1', '0.2.0', '0.2.2', '0.2.3-alpha.4', '0.2.3', '0.2.4', '0.2.9',
    '0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4',
    '0.3.0', '0.3.1', '0.3.9',
    ...verified040,
  ]
  const broken = []
  for (const [name, range] of dshPeers()) {
    const floor = semver.minVersion(range, { includePrerelease: true })
    for (const rt of versions) {
      if (floor && semver.lt(rt, floor)) continue
      if (!semver.satisfies(rt, range, { includePrerelease: true })) {
        broken.push(`${name}: ${range} does not admit dsh ${rt}`)
      }
    }
  }
  assert.deepEqual(broken, [], `DSH would skip this bundle:\n  ${broken.join('\n  ')}`)
})

test('npm default rules admit every stable DSH line each peer targets', () => {
  if (!semver) return
  // npm 解析 peers 时不含 prerelease，除非该 tuple 自身出现带 prerelease 的
  // 比较器；一条开区间无法覆盖任意 future 的 0.3.x prerelease。DSH 在声明了
  // engines.dsh 时不看 peers（加载判据见下面的 loader 测试），所以 npm 规则下
  // 只要求每条 peer 各自的目标线到 0.4.0 之前的稳定版全部满足。
  const versions = ['0.1.0', '0.1.2', '0.1.5', '0.1.7', '0.2.0', '0.2.3', '0.2.9', '0.3.0', '0.3.9']
  const broken = []
  for (const [name, range] of dshPeers()) {
    const floor = semver.minVersion(range, { includePrerelease: true })
    for (const rt of versions) {
      if (floor && semver.lt(rt, floor)) continue // 0.1.0 / 0.1.1 predate the client-side peers
      if (!semver.satisfies(rt, range)) broken.push(`${name}: ${range} does not admit dsh ${rt}`)
    }
  }
  assert.deepEqual(broken, [], `npm peer resolution would reject:\n  ${broken.join('\n  ')}`)
})

test('the DSH loader admits every verified prerelease on every peer', () => {
  if (!semver) return
  for (const [name, range] of dshPeers()) {
    for (const version of verifiedPrereleases) {
      assert.ok(
        semver.satisfies(version, range, { includePrerelease: true }),
        `${name} blocks verified prerelease ${version} (${range})`,
      )
    }
  }
})

test('unverified 0.4 prereleases and everything after them are rejected under both rules', () => {
  if (!semver) return
  const versions = ['0.4.0-0', '0.4.0-alpha.4', '0.4.0-alpha.9', '0.4.0-rc.2', '0.4.0', '0.4.1', '0.5.0', '1.0.0']
  for (const [name, range] of dshPeers()) {
    for (const includePrerelease of [false, true]) {
      for (const rt of versions) {
        assert.equal(
          semver.satisfies(rt, range, { includePrerelease }),
          false,
          `${name} must not promise ${rt} (${range}, includePrerelease=${includePrerelease})`,
        )
      }
    }
  }
})

test('each peer lower bound still admits the exact version it originally targeted', () => {
  if (!semver) return
  // 每条 peer 的下界都来自它自己的原始 caret，扩成开区间后必须仍然包含它
  // —— 否则等于在修 0.2 的同时悄悄抬高了 0.1 的门槛。
  for (const [name, range] of dshPeers()) {
    const lower = String(range).match(/>=\s*([^\s<]+)/)?.[1]
    assert.ok(lower, `${name} must have a parseable lower bound (${range})`)
    assert.ok(
      semver.satisfies(lower, range, { includePrerelease: true }),
      `${name}: lower bound ${lower} must satisfy its own range ${range}`,
    )
  }
})

test('the authoritative engines range mirrors the DSH peer boundary', () => {
  assert.equal(pkg.engines?.dsh, pkg.peerDependencies['@deepseek-ai/dsh-tools'])
  assert.equal(pkg.dsh?.engines?.dsh, pkg.engines?.dsh, 'the legacy annotation must not drift')
  assert.ok(String(pkg.engines?.dsh).trim().includes(CAP), `engines.dsh must cap at ${CAP}`)
})

test('cordis admits both existing hosts and the alpha.4 host under npm rules', () => {
  const range = pkg.peerDependencies['@deepseek-ai/cordis']
  assert.match(range, /^\^4\.0\.4 \|\| ~4\.2\.0-alpha\.3 \|\| ~4\.2\.2-alpha\.3$/)
  if (!semver) return
  assert.ok(semver.satisfies('4.1.0', range))
  assert.ok(semver.satisfies('4.2.0-alpha.3', range))
  assert.ok(semver.satisfies('4.2.0', range)) // 0.3.0-rc.1 hosts run cordis 4.2.0
  assert.ok(semver.satisfies('4.2.1', range)) // 0.3.0-rc.3 and rc.4 hosts run cordis 4.2.1
  assert.ok(semver.satisfies('4.2.2-alpha.3', range)) // 0.4.0-alpha.1 hosts run cordis 4.2.2-alpha.3
  assert.ok(semver.satisfies('4.2.2-alpha.4', range)) // DSH 0.4.0-alpha.2 and alpha.3
  assert.ok(semver.satisfies('4.2.2', range))
  assert.ok(semver.satisfies('4.3.0', range)) // 0.4.0-rc.1 hosts run cordis 4.3.0
})

test('lockfile root manifest has the same compatibility declarations', () => {
  const lock = JSON.parse(readFileSync(path.join(here, '..', 'package-lock.json'), 'utf8'))
  assert.deepEqual(lock.packages?.['']?.peerDependencies, pkg.peerDependencies)
  assert.deepEqual(lock.packages?.['']?.engines, pkg.engines)
})

test('the real DSH app-boot gate accepts this manifest', { skip: !process.env.IT_DSH_MODULES }, async () => {
  const require = createRequire(path.join(path.resolve(process.env.IT_DSH_MODULES), '__compat__.cjs'))
  const boot = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href)
  assert.equal(boot.getDshRuntimeVersion(), require('@deepseek-ai/dsh/package.json').version)
  assert.equal(boot.evaluatePluginCompatibility(pkg), undefined)
  // #461: the host checks the installed artifact, which can lag behind main.
  const installed = require('dsh-remote/package.json')
  assert.equal(installed.version, pkg.version)
  assert.equal(boot.evaluatePluginCompatibility(installed), undefined)
  // engines.dsh is authoritative on 0.2.3-alpha.4 and later, even if a peer is
  // deliberately made incompatible for this focused probe of the real host.
  const engineOnly = { ...pkg, peerDependencies: { '@deepseek-ai/dsh-tools': '0.1.0' } }
  assert.equal(boot.evaluatePluginCompatibility(engineOnly), undefined)
  for (const rt of ['0.2.3-alpha.4', '0.3.0-rc.1', '0.3.0-rc.4', '0.3.0', '0.3.9', ...verified040]) {
    assert.equal(boot.evaluatePluginCompatibility(pkg, {}, rt), undefined, `the real loader must admit ${rt}`)
  }
  for (const rt of ['0.4.0-0', '0.4.0-alpha.4', '0.4.0-rc.2', '0.4.0', '0.5.0']) {
    assert.ok(boot.evaluatePluginCompatibility(pkg, {}, rt), `the real loader must reject ${rt}`)
  }
})
