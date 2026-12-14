import { deepStrictEqual, match, strictEqual, throws } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { preflight, readInputs } from '../scripts/mint-package-preflight.js'

// Use real package settings, synthetic version metadata and isolated fixtures.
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

// Inert headers only, with no code or real certificates. An in-bounds directory
// is not evidence of a trusted signature.
function header (magic: number, table: boolean) {
  const bytes = Buffer.alloc(512)
  bytes.write('MZ')
  bytes.writeUInt32LE(64, 60)
  bytes.write('PE', 64)
  bytes.writeUInt16LE(1, 64 + 6)
  bytes.writeUInt16LE(magic === 0x10b ? 224 : 240, 64 + 20)
  const optional = 64 + 24
  const directories = optional + (magic === 0x10b ? 96 : 112)
  bytes.writeUInt16LE(magic, optional)
  bytes.writeUInt32LE(16, directories - 4)
  if (table) {
    bytes.writeUInt32LE(384, directories + 32)
    bytes.writeUInt32LE(128, directories + 36)
  }
  return bytes
}

describe('Mint Stylus output checks', () => {
  let root: string
  const installer = 'release/MintStylus-1.10.0-x64.exe'
  const app = 'out/Mint Stylus-win32-x64/Mint Stylus.exe'
  const check = () => preflight('win-x64', candidate(), true, root).errors
  function put (name: string, bytes: Buffer) {
    const filename = join(root, name)
    mkdirSync(dirname(filename), { recursive: true })
    writeFileSync(filename, bytes)
  }

  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'mint-check-')) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  it('checks both a PE32 installer and PE32+ app without altering files', () => {
    put(installer, header(0x10b, true))
    put(app, header(0x20b, true))
    deepStrictEqual(check(), [])
    deepStrictEqual(readFileSync(join(root, installer)), header(0x10b, true))
    deepStrictEqual(readFileSync(join(root, app)), header(0x20b, true))
  })

  it('flags a missing installer signature table independently of the app', () => {
    put(installer, header(0x10b, false))
    put(app, header(0x20b, true))
    deepStrictEqual(check(), [`Missing or malformed embedded signature table: ${installer}`])
  })

  it('checks the packaged app even when the installer has a table', () => {
    put(installer, header(0x10b, true))
    deepStrictEqual(check(), [`Missing or empty regular file: ${app}`])
    put(app, header(0x20b, false))
    deepStrictEqual(check(), [`Missing or malformed embedded signature table: ${app}`])
  })

  it('rejects truncated files and references beyond the file', () => {
    put(installer, header(0x10b, true).subarray(0, 40))
    put(app, header(0x20b, true).subarray(0, 500))
    strictEqual(check().length, 2)
  })

  it('rejects an undeclared directory or an invalid executable offset', () => {
    const stub = header(0x10b, true)
    stub.writeUInt32LE(4, 64 + 24 + 92)
    const payload = header(0x20b, true)
    payload.writeUInt32LE(0xffffffff, 60)
    put(installer, stub)
    put(app, payload)
    strictEqual(check().length, 2)
  })

  it('leaves configuration-only and macOS file checks independent', () => {
    deepStrictEqual(preflight('win-x64', candidate(), false, root).errors, [])
    put('release/MintStylus-1.10.0-arm64.dmg', Buffer.from('fixture'))
    deepStrictEqual(preflight('mac-arm', candidate(), true, root).errors, [])
  })
})
