import { deepStrictEqual } from 'node:assert'
import { readFileSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, it } from 'mocha'

interface Forge {
  packagerConfig: { extraResource?: string | string[] }
  hooks: { generateAssets: (config: Forge, platform: string, arch: string) => Promise<void> }
}

const source = readFileSync('forge.config.js', 'utf8')

// Exercise the real hook with isolated host settings, cached Pandoc inputs
// and no downloads or filesystem writes. Never patch the test runner's process.
function fixture (host: string, bundlePandoc = true) {
  const mod = { exports: {} as Forge }
  const path = host === 'win32' ? win32 : posix
  const env = { BUNDLE_PANDOC: bundlePandoc ? '1' : '0' }
  const copies: string[] = []
  const modules: Record<string, unknown> = {
    path,
    fs: {
      promises: {
        lstat: async () => ({}),
        copyFile: async (from: string, to: string) => { copies.push(path.basename(from) + ' -> ' + path.basename(to)) }
      }
    },
    child_process: {},
    '@electron-forge/plugin-fuses': {},
    '@electron/fuses': {},
    './scripts/get-git-hash.js': { getGitHash: async () => 'fixture' }
  }
  runInNewContext(source, {
    module: mod,
    __dirname: path.resolve(),
    require: (name: string) => modules[name],
    process: { platform: host, env }
  })
  const config = mod.exports
  const generate = async (target: string, arch: string) => {
    await config.hooks.generateAssets(config, target, arch)
    const files = config.packagerConfig.extraResource
    if (!Array.isArray(files)) throw new Error('Expected an array after generateAssets')
    return Array.from(files, file => path.basename(file))
  }
  return { config, generate, copies, env }
}

describe('Mint Stylus Forge resources', () => {
  for (const host of ['darwin', 'linux', 'win32']) {
    it(`selects files by target and not by the ${host} host`, async () => {
      const { config, generate, copies } = fixture(host)
      const extra = config.packagerConfig.extraResource
      if (!Array.isArray(extra)) throw new Error('Expected initial resources array')
      extra.push('keep-me.txt')
      const mac = ['keep-me.txt', 'icon.code.icns', 'pandoc']
      deepStrictEqual(await generate('darwin', 'x64'), mac)
      deepStrictEqual(await generate('darwin', 'arm64'), mac)
      deepStrictEqual(await generate('win32', 'x64'), ['keep-me.txt', 'pandoc.exe'])
      deepStrictEqual(await generate('linux', 'x64'), ['keep-me.txt', 'pandoc'])
      deepStrictEqual(copies, [
        'pandoc-darwin-x64 -> pandoc', 'pandoc-darwin-arm -> pandoc',
        'pandoc-win32-x64.exe -> pandoc.exe', 'pandoc-linux-x64 -> pandoc'
      ])
    })
  }

  it('preserves single-file resources and drops stale binaries when bundling is disabled', async () => {
    const { config, generate, env } = fixture('linux')
    config.packagerConfig.extraResource = 'my-extra.txt'
    deepStrictEqual(await generate('win32', 'x64'), ['my-extra.txt', 'pandoc.exe'])
    env.BUNDLE_PANDOC = '0'
    deepStrictEqual(await generate('darwin', 'arm64'), ['my-extra.txt', 'icon.code.icns'])
    delete config.packagerConfig.extraResource
    deepStrictEqual(await generate('linux', 'x64'), [])
  })

  it('keeps the document icon only on macOS even without Pandoc', async () => {
    const { generate, copies } = fixture('darwin', false)
    deepStrictEqual(await generate('darwin', 'arm64'), ['icon.code.icns'])
    deepStrictEqual(await generate('win32', 'x64'), [])
    deepStrictEqual(copies, [])
  })
})
