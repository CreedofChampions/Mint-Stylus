// Read-only checks for the fork's desktop packages. Never run a build script.
const { readFileSync, lstatSync, openSync, readSync, closeSync } = require('node:fs')
const { join } = require('node:path')
const { parse } = require('yaml')
const semver = require('semver')

const root = join(__dirname, '..')
const targets = {
  'win-x64': { platform: 'win', arch: 'x64', format: 'nsis', ext: 'exe' },
  'mac-x64': { platform: 'mac', arch: 'x64', format: 'dmg', ext: 'dmg' },
  'mac-arm': { platform: 'mac', arch: 'arm64', format: 'dmg', ext: 'dmg' }
}

function readInputs () {
  const read = name => readFileSync(join(root, name), 'utf8')
  return {
    pkg: JSON.parse(read('package.json')),
    builder: parse(read('electron-builder.yml')),
    guide: read('INSTALL.md')
  }
}

// Inspect only fixed-size headers, never the certificate contents. A missing
// table rules out an embedded signature; its presence proves no trust.
// https://learn.microsoft.com/windows/win32/debug/pe-format#optional-header-data-directories-image-only
function hasCertificateTable (filename, size) {
  const fd = openSync(filename, 'r')
  const read = (position, length) => {
    if (position + length > size) return null
    const bytes = Buffer.alloc(length)
    return readSync(fd, bytes, 0, length, position) === length ? bytes : null
  }
  try {
    const dos = read(0, 64)
    if (dos?.readUInt16LE(0) !== 0x5a4d) return false
    const offset = dos.readUInt32LE(60)
    const pe = read(offset, 26)
    if (offset < 64 || pe?.readUInt32LE(0) !== 0x4550) return false

    // NSIS can use PE32 even when the packaged app is PE32+.
    const magic = pe.readUInt16LE(24)
    const directories = magic === 0x10b ? 96 : magic === 0x20b ? 112 : 0
    const headerSize = pe.readUInt16LE(20)
    if (!directories || headerSize < directories + 5 * 8) return false
    const optional = read(offset + 24, directories + 5 * 8)
    if (!optional || optional.readUInt32LE(directories - 4) < 5) return false

    // The fifth data directory uses an absolute file offset, not an RVA.
    const start = optional.readUInt32LE(directories + 32)
    const length = optional.readUInt32LE(directories + 36)
    const endOfHeaders = offset + 24 + headerSize + pe.readUInt16LE(6) * 40
    return start >= endOfHeaders && start % 8 === 0 &&
      length > 8 && length % 8 === 0 && start + length <= size
  } finally {
    closeSync(fd)
  }
}

function preflight (target, { pkg, builder, guide }, checkFile = false, directory = root) {
  if (!Object.hasOwn(targets, target)) throw new Error('Choose win-x64, mac-x64 or mac-arm.')
  const { platform, arch, format, ext } = targets[target]
  const { version, scripts } = pkg
  if (!/^\d+\.\d+\.\d+$/.test(version) || !semver.valid(version)) throw new Error('Expected a stable package version.')
  const errors = []
  const windows = platform === 'win'
  const native = windows
    ? 'Windows x64: Git Bash, C++ build tools, native nodehun and bundled Windows x64 Pandoc.'
    : `macOS ${arch}: native nodehun, fsevents and Pandoc for the target. Nibblet needs a separate ZIP and checksums, not this DMG.`
  const output = `release/MintStylus-${version}-${arch}.${ext}`
  const config = builder[platform]
  if (pkg.name !== 'mint-stylus' || pkg.productName !== 'Mint Stylus' ||
      builder.appId !== 'app.mintstylus' || builder.productName !== pkg.productName ||
      builder.directories?.output !== 'release' || !Array.isArray(config?.target) || !config.target.includes(format) ||
      config.artifactName !== 'MintStylus-${version}-${arch}.${ext}') {
    errors.push('Check the Mint Stylus identity, target, output directory and artifact name in electron-builder.yml.')
  }
  const host = windows ? 'win32' : 'darwin'
  const app = `out/Mint Stylus-${host}-${arch}` + (windows ? '' : '/Mint Stylus.app')
  const env = `cross-env NODE_ENV=production MINT_STYLUS_DISABLE_UPDATE_CHECK=1 npm_config_arch=${arch}`
  if (scripts[`package:${target}`] !== `${env} electron-forge package --platform=${host} --arch=${arch}` ||
      scripts[`release:${target}`] !== `electron-builder --${platform} --${arch} --publish never --prepackaged "${app}"`) {
    errors.push('Check the package target and the local-only release command in package.json.')
  }
  // A link in the guide is evidence of a reserved name, not proof of a live download.
  const published = [...guide.matchAll(/https:\/\/nibblet\.net\/downloads\/mint-stylus\/MintStylus-(\d+\.\d+\.\d+)-(?:x64\.exe|mac-(?:x64|arm64)\.zip)\b/g)]
  if (!published.length) {
    errors.push('No recognised Mint Stylus download versions in INSTALL.md. Check the download names first.')
  } else if (published.some(([, v]) => !semver.valid(v) || !semver.gt(version, v))) {
    errors.push('Use a version newer than the downloads documented in INSTALL.md before sharing a new build.')
  }
  if (checkFile) {
    for (const name of windows ? [output, `${app}/Mint Stylus.exe`] : [output]) {
      const filename = join(directory, name)
      const file = lstatSync(filename, { throwIfNoEntry: false })
      if (!file?.isFile() || file.size === 0) {
        errors.push(`Missing or empty regular file: ${name}`)
      } else if (windows && !hasCertificateTable(filename, file.size)) {
        errors.push(`Missing or malformed embedded signature table: ${name}`)
      }
    }
  }
  return { output, native, errors }
}

module.exports = { preflight, readInputs }

if (require.main === module) {
  try {
    const [target, flag, ...extra] = process.argv.slice(2)
    if (extra.length || (flag !== undefined && flag !== '--check-output')) throw new Error('Only --check-output is supported.')
    const result = preflight(target, readInputs(), flag === '--check-output')
    console.log('Local checks only. No builds, uploads or live download verification.')
    console.log(result.native)
    if (flag && target === 'win-x64') {
      console.log('Header check only. Verify the installer and installed app signatures and publisher separately on Windows.')
    }
    console.log('Expected:', result.output)
    if (result.errors.length === 0) console.log(flag ? 'Configuration and file presence checked.' : 'Configuration checked; file not inspected.')
    for (const error of result.errors) console.error(error)
    if (result.errors.length) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
