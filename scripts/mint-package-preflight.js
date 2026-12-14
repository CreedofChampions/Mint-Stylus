// Read-only checks for the fork's desktop packages. Never run a build script.
const { readFileSync, lstatSync } = require('node:fs')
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

function preflight (target, { pkg, builder, guide }, checkFile = false) {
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
    const file = lstatSync(join(root, output), { throwIfNoEntry: false })
    if (!file?.isFile() || file.size === 0) errors.push(`Missing or empty regular file: ${output}`)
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
    console.log('Expected:', result.output)
    if (result.errors.length === 0) console.log(flag ? 'Configuration and file presence checked.' : 'Configuration checked; file not inspected.')
    for (const error of result.errors) console.error(error)
    if (result.errors.length) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
