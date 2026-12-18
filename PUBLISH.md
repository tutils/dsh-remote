# Publish Guide — dsh-remote

Current product: a **remote-work assistant** for DeepSeek Harness (multi-machine
SSH, remote workspace picker, 21 `rw_*` tools, conflict-aware SFTP sync, port
forwarding, optional sidebar editor). This is **not** the early “print SSH
tunnel commands” plugin.

## 0. Automated release (preferred)

Push a tag whose name matches `package.json` (`vX.Y.Z`) and
`.github/workflows/release.yml` does the rest: full gates on a script-free
tree, `npm publish --provenance`, GitHub Release from the CHANGELOG section,
and a real install check of the published tarball.

One-time setup: repo secret `NPM_TOKEN` (Granular Access Token, Bypass-2FA,
publish on dsh-remote). The manual path below stays as the fallback and as the
documentation of what the pipeline does.

## 1. Version and changelog

Bump `package.json` and lockfile `version`, synchronize `CLIENT_VERSION` in
`lib/client.js` (checked by `test/client-lifecycle.test.js`), add a section to `CHANGELOG.md`, keep
`README.md` (Chinese, the repository front page) and `README.en.md` (English)
in sync (tool list, config table, Desktop notes). `README.zh.md` is a redirect
stub kept only for old external links — do not put content in it.

## 2. Checks

```bash
for f in lib/*.js; do node --check "$f"; done
node check.mjs
node scripts/verify-bundled-deps.mjs   # 提交的 ssh2 运行时闭包必须完整且被 git 跟踪
npm test
# Proves the PREVIOUS release's updater can install this candidate completely
# (the #126 half-updated-tree class). Installs npm `latest` into a scratch dir
# and drives ITS updater against the packed candidate — run it BEFORE publish,
# while latest still names the version users would update FROM.
node scripts/verify-self-update.mjs
```

Optional: `scripts/boot-smoke.sh` if a desktop harness is installed.

## 3. Publish to npm

**0.8.47 起发布包带 `bundleDependencies`（ssh2 及其硬依赖闭包随 tarball 分发，
为绕开 pnpm 11 默认拦截依赖构建脚本导致的安装失败，issue #57）。**
bundled 依赖是从本地 `node_modules` 原样打进 tarball 的，所以发布前必须保证
本地依赖树是**没跑过 install 脚本**的干净状态，否则本机编出的 `.node` 原生
二进制会混进 tarball 分发给所有平台：

```bash
npm install --ignore-scripts   # 刷新依赖树但不构建任何原生产物
npm publish                    # Granular Access Token with Bypass-2FA (npm 2026 policy)
```

### GitHub 安装（本 fork 额外要求）

`dsh plugin --profile web add github:tutils/dsh-remote` 走的是 **git 打包**，不是
上面的 npm 发布流程：pnpm 对 `bundleDependencies` 不会执行 registry 安装，git
clone 里也不会出现 `node_modules`。所以本仓库把 ssh2 的 JS 运行时闭包**提交进了
git**，`.gitignore` 只放行这 5 个目录：

```
node_modules/ssh2  node_modules/asn1  node_modules/bcrypt-pbkdf
node_modules/tweetnacl  node_modules/safer-buffer
```

闭包只保留运行时文件：没有 `cpu-features` / `nan` / `buildcheck`（ssh2 只在
try/catch 里 `require('cpu-features')`，缺了就退到纯 JS 实现），也没有 ssh2 的
`test/` 与 `examples/`（其中含测试私钥，不该入库），更没有 `.node` 构建产物。
升级 ssh2 或它的依赖后按下面刷一遍，并提交 node_modules：

```bash
npm install --ignore-scripts
node scripts/bundle-runtime-deps.mjs    # 只把运行时文件拷回 node_modules/
node scripts/verify-bundled-deps.mjs    # 闭包完整性 + 是否被 git 跟踪
git add node_modules && git commit -m "chore(bundle): refresh ssh2 runtime closure"
```

`npm install` / `npm ci` 会就地改写这些被跟踪的目录（git 显示为修改或删除），刷完
要么按上面提交，要么 `git checkout -- node_modules` 复原。`npm publish` 不受影响：
npm 打 tarball 时仍会带上 bundled 闭包，`files` 字段不作用于 bundled 依赖，发布前
的 `scripts/verify-release-package.mjs` 继续兜底。

### 自动更新的来源（本 fork）

插件的自更新（`lib/update.js` 的 `fetchLatestVersion` + `applyUpdate(..., { source })`）
**只读本 fork 的 GitHub**，而且刻意不用 `api.github.com`：匿名 API 每小时每 IP 只有
60 次（共享出口很容易耗尽，实测已剩 0）。探测只发两个请求：

```
raw.githubusercontent.com/tutils/dsh-remote/main/package.json   → 版本号
codeload.github.com/tutils/dsh-remote/tar.gz/refs/heads/main    → 该分支归档
```

npm registry 与 GitHub API 都不参与，因此上游发版不会覆盖 fork（曾发生过一次：上游
2.0.0 把 fork 换掉，被移除的侧边栏圆点又回来了）。下载后仍会校验归档内
`package.json` 的 version 与目标一致，不一致就整单回滚。

**规则：推送后把 `package.json` 的 `version` 加一（同时同步 `lib/client.js` 的
`CLIENT_VERSION`），自动更新才会生效；版本相同则什么都不会覆盖。** 启动自修复
（`lib/self-heal.js`）走同一个来源。

GitHub: tag `vX.Y.Z` and use the CHANGELOG section as the release notes — do not
retype it. Extract it mechanically so the Release and the CHANGELOG cannot drift:

```bash
node scripts/extract-release-notes.mjs 0.8.36 > /tmp/notes.md
gh release create v0.8.36 --title "0.8.36 — <short title>" --notes-file /tmp/notes.md
```

Then confirm all three places agree:

```bash
node scripts/check-releases.mjs      # tag <-> GitHub Release <-> npm tarball
```

**Do not treat a tarball 404 (or `npm view` failing) right after publishing as a
failure.** The registry packument can list the new version and move `latest`
while the CDN still 404s the tarball, which makes `npm install <pkg>@<ver>` report
`ETARGET: No matching version found`. Wait for the artifact, then verify for real:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://registry.npmjs.org/dsh-remote/-/dsh-remote-<ver>.tgz
npm install dsh-remote@<ver>   # in a scratch dir: the authoritative check
```

## 4. Topics / discovery

Repo **About → Topics**:

```
dsh-plugin  deepseek-harness  remote  ssh  tunnel  plugin
```

README references the real `docs/cover.png` through an absolute raw GitHub URL
so GitHub and npm can both render it. Repository social-preview configuration is separate.

## 5. Install blurb (awesome lists)

```markdown
## dsh-remote

Remote-work assistant for DeepSeek Harness: connect to SSH machines, pick a
remote workspace, and let the agent operate there (list/read/edit/exec/sync)
without exposing the harness on `0.0.0.0`.

- **Repo**: https://github.com/flymysql/dsh-remote
- **npm**: https://www.npmjs.com/package/dsh-remote
- **Install**: `dsh plugin add dsh-remote`
```


## Stable release acceptance

Publishing a stable version requires successful Linux/macOS/Windows checks on Node 22 and 24, coverage gates, and the isolated Agent/Web acceptance workflow. DSH 0.2.2 acceptance runs on Node 24 because that host requires ≥24.9. Native and PTC cases use an actual Agent loop, SSH/SFTP, compiler and browser; the scripted adapter is explicitly identified. Live-model validation must be recorded separately with `IT_AGENT_REAL_MODEL=1` and an environment-injected API key. Do not count an environment-blocked run as passed.

The release workflow now waits for those jobs before publishing. Stable versions use npm `latest`; prereleases use `next` and a GitHub prerelease. `scripts/release-channel.mjs` owns that decision. A release candidate is not a stable product declaration.

Pack from a script-free dependency tree and inspect the actual archive:

```sh
npm ci --legacy-peer-deps --ignore-scripts --no-audit --no-fund
node scripts/prepare-npm-readme.mjs # on the isolated publish staging tree
npm pack --ignore-scripts
node scripts/verify-release-package.mjs dsh-remote-<version>.tgz
node scripts/verify-self-update.mjs --tarball dsh-remote-<version>.tgz
```

The package gate rejects platform-specific `.node` build output, application credentials and local/test fixtures. Known public protocol keys bundled by upstream ssh2 are permitted. The update gate checks both upgrade from npm latest and rollback to it. In a proxy-restricted Node 24 cloud session, use its inherited proxy settings and `NODE_USE_ENV_PROXY=1` for standalone network checks.

Before stable publication, update the bilingual READMEs, changelog, migration guide, homepage and rendered cover/feature images. README images use absolute raw GitHub URLs so npm renders the same assets. Publish repository content before npm, then verify those public URLs, the npm README/version and the release artifact. Follow [SUPPORT.md](SUPPORT.md) and the contributor guide for community routes; discussion templates only apply after matching categories are enabled on GitHub.

`package.json.readme` is body text, not a filename. npm may also select `README.zh.md` (the compatibility redirect) when multiple localized files exist. The workflow fills the complete canonical `README.md` body in its disposable publish tree before packing; do not hand-maintain a duplicate body in the source manifest. Verify the public registry README after publication.
