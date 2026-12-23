// CI only: grants permissions to the real Orca identity once, then updates from 1.4.320 and back.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const { homedir } = require('node:os')
const { join } = require('node:path')
assert.equal(process.env.GITHUB_ACTIONS, 'true')
const { sh, log, base, released, next, env, drop } = require('./orchestrate.cjs')
const LSR =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
const SYS = '/Library/Application Support/com.apple.TCC/TCC.db',
  USER = join(homedir(), 'Library/Application Support/com.apple.TCC/TCC.db')
const GRANTS = [
  [SYS, 'Accessibility', 2],
  [SYS, 'ScreenCapture', 2],
  [SYS, 'ListenEvent', 0],
  [SYS, 'SystemPolicyAllFiles', 2],
  [USER, 'SystemPolicyDesktopFolder', 2],
  [USER, 'SystemPolicyDocumentsFolder', 0],
  [USER, 'SystemPolicyDownloadsFolder', 2],
  [USER, 'SystemPolicyRemovableVolumes', 2],
  [USER, 'Microphone', 2],
  [USER, 'Calendar', 0],
  [USER, 'AppleEvents', 2]
]
const sql = (db, q) => execFileSync('sudo', ['/usr/bin/sqlite3', db, q], { encoding: 'utf8' })
const blob = (t) => {
  const r = sh(`/usr/bin/codesign -d -r- "${t}" 2>/dev/null`).split('designated => ')[1].trim()
  const f = join(base, 'csreq.bin')
  execFileSync('/usr/bin/csreq', ['-r', `=${r}`, '-b', f])
  return fs.readFileSync(f).toString('hex')
}
const rows = () =>
  [SYS, USER].flatMap((db) =>
    sql(
      db,
      "SELECT service, client, auth_value, hex(csreq) FROM access WHERE client LIKE '%orca%' ORDER BY 1,2;"
    )
      .split('\n')
      .filter(Boolean)
  )
const login = () => {
  const d = sh('sudo /usr/bin/sfltool dumpbtm')
  assert.match(d, /Records for UID/)
  return d
    .split('\n')
    .filter((l) => /orca/i.test(l))
    .map((l) => l.trim())
    .sort()
}
const installed = '/Applications/Orca.app',
  probe = join(base, 'probe')
let k = 0
/** The app runs as its own launchd job, so macOS does not judge it as the CI runner. */
function asApp(arm, layout, spec) {
  sh(
    `rm -rf "${installed}"; cp -cR "${layout}" "${installed}"; ${LSR} -f "${installed}"`
  )
  const report = join(base, `p${k}.json`),
    label = `orca-proof.${process.pid}.${k++}`,
    plist = `${report}.plist`
  fs.writeFileSync(
    plist,
    JSON.stringify({
      Label: label,
      RunAtLoad: true,
      EnvironmentVariables: env(),
      StandardErrorPath: `${report}.log`,
      StandardOutPath: `${report}.log`,
      ProgramArguments: [
        join(installed, 'Contents/MacOS/Orca'),
        join(base, `${arm}.cjs`),
        JSON.stringify({ app: installed, report, probe, terminal: true, ...spec })
      ]
    })
  )
  const g = `gui/${process.getuid()}`
  sh(`plutil -convert xml1 "${plist}"; launchctl bootstrap ${g} "${plist}"`)
  for (let i = 0; i < 240 && !fs.existsSync(report); i++) {
    sh('sleep 0.5')
  }
  sh(`sleep 1; launchctl bootout ${g}/${label} 2>/dev/null || true`)
  assert(fs.existsSync(report), fs.readFileSync(`${report}.log`, 'utf8').slice(-2000))
  return JSON.parse(fs.readFileSync(report, 'utf8'))
}
sh(`swiftc -O -o "${probe}" "${process.env.PROBE_SOURCE}"`)
for (const a of [released, next]) {
  sh(`${LSR} -u "${a}" || true`)
}
function pass(name, runtime) {
  const s = []
  const go = (state, layout, spec) => s.push([state, asApp('drv', layout, spec)])
  const old = `${base}/v${k}`
  // An old host stays when 1.4.320 is updated with a terminal open; a new profile starts the new host.
  go('released', released, { userData: old, version: '1.4.320' })
  go('updated-old-host', next, { userData: old, version: '1.4.321', runtime })
  go('stop-old', next, { userData: old, version: '1.4.321', runtime, stop: true })
  const u = `${base}/v${k}`
  go('new-host', next, { userData: u, version: '1.4.321', runtime })
  sh(`kill -9 ${s.at(-1)[1].pid}; sleep 3`)
  go('daemon-killed', next, { userData: u, version: '1.4.321', runtime })
  go('back-to-1.4.320', released, { userData: u, version: '1.4.320' })
  go('forward-again', next, { userData: u, version: '1.4.321', runtime, stop: true })
  for (const [state, r] of s) {
    log('privacy', {
      pass: name,
      state,
      error: r.error,
      pid: r.pid,
      skew: r.skewMs,
      shell: r.shell,
      firstRun: r.firstRun,
      copiesAfterAsking: r.copiesAfterAsking,
      ran: r.ran,
      host: r.host,
      hostExitMs: r.hostExitMs,
      retired: r.copiesAfterRetiring,
      responsible: ['kept', 'fresh', 'app'].map((x) =>
        r[x]?.responsible?.split('/').slice(-6).join('/')
      ),
      decisions: r.fresh?.decisions
    })
    assert.equal(r.error, undefined)
    if (r.firstRun) {
      assert.deepEqual(r.firstRun.after, r.firstRun.before, 'the first run registers nothing')
      assert.deepEqual(r.firstRun.log, [], 'the first run asks for nothing')
    }
    for (const who of ['kept', 'fresh', 'app']) {
      assert.equal(
        r[who].resolvesTo,
        installed,
        `${state}: the app is still com.stablyai.orca for ${who}`
      )
    }
  }
  const [, , , fresh, killed, back, again] = s.map(([, r]) => r)
  assert(fresh.host.own && again.host.pid === fresh.host.pid && killed.pid !== fresh.pid && back.pid !== killed.pid)
  log('retired', again.copiesAfterRetiring)
  drop(old)
  drop(u)
  return s
}
for (const [name, app, version] of [['1.4.320', released, '1.4.320'], ['new', next, '1.4.321']]) {
  for (const crash of [false, true]) {
    const u = `${base}/v${k}`
    const a = asApp('drv', app, { userData: u, version })
    if (crash) sh(`kill -9 ${a.pid}; sleep 3`)
    const b = asApp('drv', app, { userData: u, version, stop: true })
    log('host-exit', { name, crash, error: b.error, sameHost: a.host.pid === b.host.pid, ms: b.hostExitMs, retired: b.copiesAfterRetiring })
    drop(u)
  }
}
const since = new Date(Date.now() - 1000)
const answers = (s) => s.map(([, r]) => ['kept', 'fresh', 'app'].map((w) => r[w].decisions))
const same = (s) => {
  const a = answers(s)
  for (const x of a.slice(1)) {
    assert.deepEqual(x, a[0])
  }
}
pass('first-question', 'node')
const asked = rows(),
  items = login()
same(pass('ungranted-node', 'node'))
same(pass('ungranted-bun', 'bun-aot'))
assert.deepEqual(rows(), asked)
const orca = blob(released),
  finder = blob('/System/Library/CoreServices/Finder.app')
assert.equal(orca, blob(next), 'both versions have one designated requirement')
for (const [db, svc, v] of GRANTS) {
  const t = svc === 'AppleEvents' ? `'com.apple.finder', X'${finder}'` : `'UNUSED', NULL`
  sql(
    db,
    `INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, csreq, flags, indirect_object_identifier_type, indirect_object_identifier, indirect_object_code_identity) VALUES ('kTCCService${svc}', 'com.stablyai.orca', 0, ${v}, 4, 1, X'${orca}', 0, 0, ${t});`
  )
}
sh('sudo killall tccd || true; sleep 2')
const granted = rows(),
  done = pass('granted-node', 'node')
same(done)
same(pass('granted-bun', 'bun-aot'))
const d = done[3][1].fresh.decisions
for (const [, svc, v] of GRANTS) {
  assert.equal(d[svc === 'AppleEvents' ? 'AutomationFinder' : svc], v ? 'granted' : 'denied', svc)
}
assert.deepEqual(rows(), granted)
assert.deepEqual(login(), items)
const prompts = sh(
  `TZ=UTC /usr/bin/log show --start '${since.toISOString().slice(0, 19).replace('T', ' ')}+0000' --info --style compact --predicate 'process == "tccd" AND eventMessage CONTAINS "PROMPT"' 2>/dev/null | grep -i orca || true`
)
assert.equal(prompts, '')
log('privacy-ok', {
  entries: granted.length,
  loginItems: items.length,
  macos: sh('sw_vers -productVersion').trim()
})
