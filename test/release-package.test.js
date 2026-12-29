import { test } from 'node:test'
import assert from 'node:assert/strict'
import { auditPackagePaths, verifyReleasePackage } from '../scripts/verify-release-package.mjs'

const files = ['package/package.json', 'package/cordis.patch.yml', 'package/lib/boot.js', 'package/lib/client.js', 'package/lib/index.js', 'package/lib/main.js', 'package/lib/sync-status.js', 'package/lib/auto-update.js', 'package/lib/file-changes.js', 'package/lib/remote-write.js', 'package/lib/workspace-search.js', 'package/lib/remote-git.js',
    'package/lib/studio.js', 'package/lib/studio-worker.js', 'package/lib/studio-flows.js', 'package/lib/unidock-bootstrap.js',
    'package/lib/engine/core/identity.js', 'package/lib/engine/core/capabilities.js', 'package/lib/engine/core/workspace.js', 'package/lib/engine/core/secret-scan.js', 'package/lib/engine/core/bundle.js', 'package/lib/engine/core/bundle-policy.js', 'package/lib/engine/core/bundle-manifest.js', 'package/lib/engine/core/bundle-bindings.js', 'package/lib/engine/core/bundle-runner.js', 'package/lib/engine/core/ssh-recipe.js', 'package/lib/engine/core/ssh-job.js', 'package/lib/engine/core/file-lock.js', 'package/lib/engine/core/task-ref.js',
    'package/lib/engine/runtime/host.js', 'package/lib/engine/runtime/docker.js',
    'package/lib/engine/execution/log-buffer.js', 'package/lib/engine/execution/services.js',
    'package/lib/engine/collab/session.js', 'package/lib/engine/collab/dispatch.js',
    'package/lib/adapters/dsh/binding.js', 'package/lib/adapters/dsh/handoff.js', 'package/lib/adapters/dsh/bundle-export.js',
    ...['core','repository','history','runtime','jobs','services','language','resources','monitor','dispatch'].map(part => 'package/lib/studio/' + part + '.py'),
    ...['package.json', 'LICENSE', 'SOURCE.md', 'lib/index.js', 'lib/client.js', 'lib/protocol/SFTP.js', 'lib/protocol/node-fs-compat.js'].map(file => 'package/lib/vendor/ssh2/' + file),
    'package/lib/vendor/jsdiff/patch/create.js', 'package/lib/vendor/jsdiff/diff/base.js', 'package/lib/vendor/jsdiff/diff/line.js', 'package/lib/vendor/jsdiff/util/params.js', 'package/lib/vendor/jsdiff/LICENSE', 'package/lib/vendor/jsdiff/SOURCE.md']
test('release package requires the new runtime files and rejects compiled platform-specific native binaries', () => {
  assert.deepEqual(auditPackagePaths([...files, 'package/node_modules/ssh2/lib/client.js']), { missing: [], forbidden: [] })
  const native = 'package/node_modules/ssh2/lib/protocol/crypto/build/Release/sshcrypto.node'
  assert.deepEqual(auditPackagePaths([...files, native]).forbidden, [native])
  assert.deepEqual(auditPackagePaths([...files, 'package/node_modules/ssh2/test/fixtures/id_rsa']).forbidden, [])
  assert.deepEqual(auditPackagePaths([...files, 'package/node_modules/ssh2/test/fixtures/.env']).forbidden, ['package/node_modules/ssh2/test/fixtures/.env'])
  assert.deepEqual(auditPackagePaths(files.slice(0, 5)).missing, files.slice(5))
})
test('release package cannot include workspaces, credentials, test fixtures, standalone CLI packages or path traversal', () => {
  const unsafe = [
    'package/.env',
    'package/.ssh/config',
    'package/machines.json',
    'package/key.pem',
    'package/scripts/manual/fixtures/agent-build-plugin.mjs',
    'package/packages/cli/bin/unidock.js',
    'package/../outside',
    'outside',
  ]
  assert.deepEqual(auditPackagePaths([...files, ...unsafe]).forbidden, unsafe)
})

test('npm itself accepts every stable host version in the supported window', async () => {
  const { readFileSync } = await import('node:fs')
  const { default: semver } = await import('semver')
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  // 单条 `>=<下界> <0.4.0-0` 区间在 npm 的默认规则下不含任意 prerelease（除非
  // 该 tuple 自己带 prerelease 比较器），所以这里只承诺稳定版；prerelease 宿主
  // 由 DSH 的加载闸门（engines.dsh + includePrerelease）接纳，见 test/compat.test.js。
  for (const [name, range] of Object.entries(manifest.peerDependencies).filter(([name]) => name.startsWith('@deepseek-ai/dsh-'))) {
    for (const version of ['0.1.2', '0.1.5', '0.1.7', '0.2.0', '0.2.1', '0.2.2', '0.2.3', '0.3.0', '0.3.9']) assert.ok(semver.satisfies(version, range), `${name} rejects ${version} under normal npm SemVer rules`)
  }
})


test('the real package audit handles archive directories containing spaces and drive colons', async t => {
  const {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const path=await import('node:path')
  const {execFileSync}=await import('node:child_process')
  // POSIX can reproduce GNU tar's colon parsing without a Windows runner;
  // Windows uses its real drive letter, where a colon in a folder is illegal.
  const directory=mkdtempSync(path.join(tmpdir(),process.platform==='win32'?'dsh package-':'dsh package:'))
  t.after(()=>rmSync(directory,{recursive:true,force:true}))
  const manifest=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'))
  for(const file of files){
    const target=path.join(directory,file)
    mkdirSync(path.dirname(target),{recursive:true})
    writeFileSync(target,file.endsWith('/package.json')?JSON.stringify(manifest):'export {}\n')
  }
  execFileSync('tar',['-czf','candidate.tgz','package'],{cwd:directory})
  const result=verifyReleasePackage(path.join(directory,'candidate.tgz'))
  assert.equal(result.version,manifest.version)
  assert.equal(result.name,'dsh-remote')
  assert.ok(result.files>=files.length)
  assert.match(result.sha256,/^[a-f0-9]{64}$/)
})
