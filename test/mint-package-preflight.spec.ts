import { deepStrictEqual, match, strictEqual, throws } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { describe, it } from 'mocha'
import { preflight, readInputs } from '../scripts/mint-package-preflight.js'

// Use the real package scripts and builder settings. Only vary version metadata
// in memory, so these checks never need to modify or produce a release.
function candidate () {
  const input = readInputs()
  input.pkg.version = '1.10.0'
  input.guide = 'https://nibblet.net/downloads/mint-stylus/MintStylus-1.9.0-x64.exe'
  return input
}

describe('Mint Stylus desktop package preflight', () => {
  it('reports the actual checkout through the read-only command', () => {
    const expected = preflight('win-x64', readInputs())
    const run = spawnSync(process.execPath, ['scripts/mint-package-preflight.js', 'win-x64'], { encoding: 'utf8' })
    strictEqual(run.status, expected.errors.length ? 1 : 0)
    strictEqual(run.stdout.includes(expected.output), true)
    strictEqual(run.stderr.trim(), expected.errors.join('\n'))
  })

  it('matches the local NSIS filename', () => {
    const result = preflight('win-x64', candidate())
    deepStrictEqual(result.errors, [])
    strictEqual(result.output, 'release/MintStylus-1.10.0-x64.exe')
  })

  it('keeps both macOS DMGs distinct from the ZIP downloads', () => {
    for (const [target, arch] of [['mac-x64', 'x64'], ['mac-arm', 'arm64']]) {
      const result = preflight(target, candidate())
      deepStrictEqual(result.errors, [])
      strictEqual(result.output, `release/MintStylus-1.10.0-${arch}.dmg`)
      match(result.native, /ZIP/)
    }
  })

  it('rejects a reserved or newer version on either platform', () => {
    const input = candidate()
    input.pkg.version = '1.9.0'
    match(preflight('win-x64', input).errors.join(), /newer/)
    input.guide += '\nhttps://nibblet.net/downloads/mint-stylus/MintStylus-1.11.0-mac-arm64.zip'
    input.pkg.version = '1.10.0'
    match(preflight('mac-arm', input).errors.join(), /newer/)
  })

  it('fails closed on missing download metadata and unsafe versions', () => {
    const input = candidate()
    input.guide = ''
    match(preflight('win-x64', input).errors.join(), /INSTALL.md/)
    input.pkg.version = '../other'
    throws(() => preflight('win-x64', input), /version/)
    throws(() => preflight('constructor', input), /Choose/)
  })

  it('rejects the inherited upstream artifact pattern', () => {
    const input = candidate()
    input.builder.win.artifactName = 'Zettlr-${version}-${arch}.${ext}'
    match(preflight('win-x64', input).errors.join(), /artifact name/)
  })

  it('rejects publishing or mismatched packaging commands without running them', () => {
    const input = candidate()
    input.pkg.scripts['release:win-x64'] = input.pkg.scripts['release:win-x64'].replace('never', 'always')
    match(preflight('win-x64', input).errors.join(), /local-only/)
    input.pkg.scripts['package:mac-arm'] = input.pkg.scripts['package:mac-x64']
    match(preflight('mac-arm', input).errors.join(), /target/)
  })
})
