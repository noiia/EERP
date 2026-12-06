import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  backendApiBase,
  backendApiVersion,
  discoverFrom,
  discoverModuleTranslations,
  discoverModuleViews,
  discoverTranslationsFrom,
  findRepoRoot,
  readConfig,
  renderClientManifest,
  renderManifest,
  renderTranslationsManifest,
  resolveRepoConfig,
  toImportSpecifier,
  topoSortModules,
  translationsForDir,
} from './module-discovery.mjs'

// A temp repo fixture: a config with a module_root, one module that declares a view
// (outside any frontend folder), and a Go-only module that must be skipped. This
// proves the external-folder pipeline end to end before auth or CRM exist.
let repo: string

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'eerp-discovery-'))
  writeFileSync(join(repo, 'eerp-config.json'), JSON.stringify({ module_root: ['mods'] }))

  const demo = join(repo, 'mods', 'demo')
  mkdirSync(join(demo, 'views'), { recursive: true })
  writeFileSync(
    join(demo, 'module.json'),
    JSON.stringify({ name: 'demo', app_mode: true, static_files: { views: ['DemoViews.ts'] } }),
  )
  writeFileSync(join(demo, 'views', 'DemoViews.ts'), 'export default { name: "demo", routes: [] }')

  const goOnly = join(repo, 'mods', 'goonly')
  mkdirSync(goOnly, { recursive: true })
  writeFileSync(join(goOnly, 'module.json'), JSON.stringify({ name: 'goonly', static_files: {} }))

  // The Go-only module ships translations anyway — i18n discovery must be independent
  // of static_files.views.
  mkdirSync(join(goOnly, 'i18n'), { recursive: true })
  writeFileSync(
    join(goOnly, 'i18n', 'goonly.pot'),
    'msgid "Name"\nmsgstr ""\n\nmsgid "Status"\nmsgstr ""\n',
  )
  writeFileSync(join(goOnly, 'i18n', 'fr.po'), 'msgid "Name"\nmsgstr "Nom"\n')
  writeFileSync(join(goOnly, 'i18n', 'de.po'), 'msgid "Name"\nmsgstr "Name"\n')
})

afterEach(() => {
  rmSync(repo, { recursive: true, force: true })
})

describe('findRepoRoot', () => {
  it('walks up to the directory holding eerp-config.json', () => {
    expect(findRepoRoot(join(repo, 'mods', 'demo', 'views'))).toBe(repo)
  })

  it('returns null when no config is reachable (e.g. a scoped Docker context)', () => {
    // The filesystem root has no eerp-config.json, so the walk-up exhausts to null.
    expect(findRepoRoot('/')).toBeNull()
  })
})

describe('discoverFrom', () => {
  it('degrades to an empty list when no config is reachable', () => {
    expect(discoverFrom('/')).toEqual([])
  })
})

describe('resolveRepoConfig', () => {
  afterEach(() => {
    delete process.env.MODULE_ROOTS
    delete process.env.REPO_ROOT
  })

  it('prefers the file-based eerp-config.json even when MODULE_ROOTS/REPO_ROOT are also set', () => {
    process.env.MODULE_ROOTS = 'wrong'
    process.env.REPO_ROOT = '/wrong'
    expect(resolveRepoConfig(join(repo, 'mods', 'demo', 'views'))).toEqual({
      repoRoot: repo,
      config: { module_root: ['mods'] },
    })
  })

  it('falls back to MODULE_ROOTS + REPO_ROOT when no eerp-config.json is reachable — core-front/Dockerfile\'s production build path', () => {
    process.env.MODULE_ROOTS = 'core/modules, extra/root'
    process.env.REPO_ROOT = '/app'
    expect(resolveRepoConfig('/')).toEqual({
      repoRoot: '/app',
      config: { module_root: ['core/modules', 'extra/root'] },
    })
  })

  it('returns null when neither source is available', () => {
    expect(resolveRepoConfig('/')).toBeNull()
  })

  it('discovers real modules end to end via the env fallback — the actual Docker scenario', () => {
    unlinkSync(join(repo, 'eerp-config.json'))
    process.env.MODULE_ROOTS = 'mods'
    process.env.REPO_ROOT = repo
    const discovered = discoverFrom(join(repo, 'core-front', 'apps', 'shell', 'scripts'))
    expect(discovered.map((m) => m.name)).toEqual(['demo'])
  })
})

describe('backendApiBase', () => {
  it('builds host:port and prepends http:// when no scheme', () => {
    expect(backendApiBase({ backend_host: '127.0.0.1', backend_port: 8080 })).toBe('http://127.0.0.1:8080')
  })

  it('keeps an explicit scheme and omits the port when empty', () => {
    expect(backendApiBase({ backend_host: 'https://api.example.com' })).toBe('https://api.example.com')
  })

  it('falls back to public_address, and returns undefined with no host', () => {
    expect(backendApiBase({ public_address: 'core-back', backend_port: 8080 })).toBe('http://core-back:8080')
    expect(backendApiBase({})).toBeUndefined()
  })
})

describe('backendApiVersion', () => {
  it('strips a leading v and returns undefined when unset', () => {
    expect(backendApiVersion({ backend_version: 'v1' })).toBe('1')
    expect(backendApiVersion({ backend_version: '2' })).toBe('2')
    expect(backendApiVersion({})).toBeUndefined()
  })
})

describe('discoverModuleViews', () => {
  it('finds modules declaring static_files.views and skips Go-only modules', () => {
    const discovered = discoverModuleViews(repo, readConfig(repo))
    expect(discovered.map((m) => m.name)).toEqual(['demo'])
    expect(discovered[0].views[0].sourceFile).toBe(
      join(repo, 'mods', 'demo', 'views', 'DemoViews.ts'),
    )
  })

  it('ignores a declared view file that does not exist on disk', () => {
    writeFileSync(
      join(repo, 'mods', 'demo', 'module.json'),
      JSON.stringify({ name: 'demo', static_files: { views: ['Missing.ts'] } }),
    )
    expect(discoverModuleViews(repo, readConfig(repo))).toEqual([])
  })

  it('still compiles a deactivated module (active: false) — gated live, not at build time', () => {
    writeFileSync(
      join(repo, 'mods', 'demo', 'module.json'),
      JSON.stringify({
        name: 'demo',
        active: false,
        app_mode: true,
        static_files: { views: ['DemoViews.ts'] },
      }),
    )
    expect(discoverModuleViews(repo, readConfig(repo)).map((m) => m.name)).toEqual(['demo'])
  })

  it('carries app_mode through, defaulting to false when module.json omits it', () => {
    expect(discoverModuleViews(repo, readConfig(repo))[0].appMode).toBe(true)

    writeFileSync(
      join(repo, 'mods', 'demo', 'module.json'),
      JSON.stringify({ name: 'demo', static_files: { views: ['DemoViews.ts'] } }),
    )
    expect(discoverModuleViews(repo, readConfig(repo))[0].appMode).toBe(false)
  })

  it('defaults displayName to name when module.json omits display_name', () => {
    expect(discoverModuleViews(repo, readConfig(repo))[0].displayName).toBe('demo')

    writeFileSync(
      join(repo, 'mods', 'demo', 'module.json'),
      JSON.stringify({
        name: 'demo',
        display_name: 'Demo App',
        static_files: { views: ['DemoViews.ts'] },
      }),
    )
    expect(discoverModuleViews(repo, readConfig(repo))[0].displayName).toBe('Demo App')
  })
})

describe('menu_color', () => {
  it('reads menu_color into color and emits it in the registration', () => {
    writeFileSync(
      join(repo, 'mods', 'demo', 'module.json'),
      JSON.stringify({ name: 'demo', app_mode: true, menu_color: '#123456', static_files: { views: ['DemoViews.ts'] } }),
    )
    const discovered = discoverModuleViews(repo, readConfig(repo))
    expect(discovered[0].color).toBe('#123456')
    expect(renderManifest(discovered, join(repo, 'apps', 'shell', 'src', 'generated'))).toContain('color: "#123456"')
  })
})

describe('translationsForDir', () => {
  it('collects .po files (locale = basename) and .pot templates, sorted', () => {
    const bundle = translationsForDir('goonly', join(repo, 'mods', 'goonly'))
    expect(bundle).not.toBeNull()
    expect(bundle!.pos.map((p: { locale: string }) => p.locale)).toEqual(['de', 'fr'])
    expect(bundle!.pots).toEqual([join(repo, 'mods', 'goonly', 'i18n', 'goonly.pot')])
  })

  it('returns null for a directory without an i18n folder', () => {
    expect(translationsForDir('demo', join(repo, 'mods', 'demo'))).toBeNull()
  })
})

describe('discoverModuleTranslations', () => {
  it('finds every module shipping i18n/, regardless of frontend views', () => {
    const discovered = discoverModuleTranslations(repo, readConfig(repo))
    expect(discovered.map((b: { name: string }) => b.name)).toEqual(['goonly'])
  })

  it('still finds the translations of a deactivated module (active: false)', () => {
    writeFileSync(
      join(repo, 'mods', 'goonly', 'module.json'),
      JSON.stringify({ name: 'goonly', active: false, static_files: {} }),
    )
    expect(discoverModuleTranslations(repo, readConfig(repo)).map((b: { name: string }) => b.name)).toEqual([
      'goonly',
    ])
  })

  it('degrades to an empty list when no config is reachable', () => {
    expect(discoverTranslationsFrom('/')).toEqual([])
  })
})

describe('renderTranslationsManifest', () => {
  it('parses catalogs at build time and registers them with the client registry', () => {
    const manifest = renderTranslationsManifest(discoverModuleTranslations(repo, readConfig(repo)))
    expect(manifest).toContain("import { translationRegistry } from '@eerp/core-front'")
    expect(manifest).toContain(
      `translationRegistry.registerTemplate({"module":"goonly","keys":["Name","Status"]})`,
    )
    expect(manifest).toContain(
      `translationRegistry.register({"locale":"fr","module":"goonly","entries":{"Name":"Nom"}})`,
    )
    expect(manifest).toContain('export { translationRegistry }')
  })

  it('emits a registration-free manifest when nothing ships i18n', () => {
    const manifest = renderTranslationsManifest([])
    expect(manifest).toContain("import { translationRegistry } from '@eerp/core-front'")
    expect(manifest).not.toContain('register(')
  })
})

describe('toImportSpecifier', () => {
  it('produces an extensionless relative path from the manifest dir to the source', () => {
    const fromDir = join(repo, 'apps', 'shell', 'src', 'generated')
    const source = join(repo, 'mods', 'demo', 'views', 'DemoViews.ts')
    const spec = toImportSpecifier(fromDir, source)
    expect(spec).toBe('../../../../mods/demo/views/DemoViews')
    expect(spec.startsWith('.')).toBe(true)
  })
})

describe('renderManifest', () => {
  const fromDir = join(repo ?? '', 'apps', 'shell', 'src', 'generated')

  it('emits relative static imports and registrations into the shared registry', () => {
    const manifest = renderManifest(
      discoverModuleViews(repo, readConfig(repo)),
      join(repo, 'apps', 'shell', 'src', 'generated'),
    )
    expect(manifest).toContain("import { moduleRegistry } from '@eerp/core-front/server'")
    expect(manifest).toContain("import m0 from '../../../../mods/demo/views/DemoViews'")
    // The fixture module declares app_mode: true — the registration carries it,
    // along with a displayName defaulted from "name" (no display_name declared).
    expect(manifest).toContain('moduleRegistry.register(m0, { appMode: true, displayName: "demo" })')
    expect(manifest).toContain('export { moduleRegistry }')
  })

  it('registers a module without app_mode plainly, still carrying its displayName', () => {
    writeFileSync(
      join(repo, 'mods', 'demo', 'module.json'),
      JSON.stringify({ name: 'demo', static_files: { views: ['DemoViews.ts'] } }),
    )
    const manifest = renderManifest(discoverModuleViews(repo, readConfig(repo)), fromDir)
    expect(manifest).toContain('moduleRegistry.register(m0, { displayName: "demo" })')
    expect(manifest).not.toContain('appMode')
  })

  it('emits an empty (registration-free) manifest when no module has views', () => {
    const manifest = renderManifest([], fromDir)
    expect(manifest).toContain("import { moduleRegistry } from '@eerp/core-front/server'")
    expect(manifest).not.toContain('register(')
  })
})

describe('renderClientManifest', () => {
  it('mirrors the server manifest through the CLIENT barrel — never the server one', () => {
    // fromDir must resolve inside the test: `repo` is (re)created per test by beforeEach.
    const fromDir = join(repo, 'apps', 'shell', 'src', 'generated')
    const manifest = renderClientManifest(discoverModuleViews(repo, readConfig(repo)), fromDir)
    // Same views, evaluated in the browser bundle: import-time behavior
    // registrations run, and each FrontModule registers with the CLIENT
    // moduleRegistry (the create wizard resolves form descriptors from it).
    expect(manifest).toContain("import { moduleRegistry } from '@eerp/core-front'")
    expect(manifest).toContain("import m0 from '../../../../mods/demo/views/DemoViews'")
    expect(manifest).toContain('moduleRegistry.register(m0, { appMode: true, displayName: "demo" })')
    expect(manifest).not.toContain('@eerp/core-front/server')
  })

  it('emits a registration-free manifest when no module has views', () => {
    const manifest = renderClientManifest([], join(repo, 'apps', 'shell', 'src', 'generated'))
    expect(manifest).toContain("import { moduleRegistry } from '@eerp/core-front'")
    expect(manifest).not.toContain('register(')
    // With zero registrations, moduleRegistry must still be referenced (the
    // export below) or the import goes unused — TS6133 on the exact "no
    // modules discovered" path CI hits (eerp-config.json is gitignored there).
    expect(manifest).toContain('export { moduleRegistry }')
  })

  it('carries depends into the register() call — the registry checks it for the extension-coverage warning', () => {
    const withDepends = [{ ...discoverModuleViews(repo, readConfig(repo))[0], depends: ['crm'] }]
    const manifest = renderClientManifest(withDepends, join(repo, 'apps', 'shell', 'src', 'generated'))
    expect(manifest).toContain(
      'moduleRegistry.register(m0, { appMode: true, depends: ["crm"], displayName: "demo" })',
    )
  })
})

/** Write a module with a trivial view file, depending on the given module names. */
function writeDependentModule(repo, name, dependsOn = []) {
  const dir = join(repo, 'mods', name)
  mkdirSync(join(dir, 'views'), { recursive: true })
  writeFileSync(
    join(dir, 'module.json'),
    JSON.stringify({ name, depends: dependsOn, static_files: { views: [`${name}.ts`] } }),
  )
  writeFileSync(join(dir, 'views', `${name}.ts`), `export default { name: "${name}", routes: [] }`)
}

describe('topoSortModules', () => {
  it('orders a straight chain: base before middle before leaf', () => {
    const modules = [
      { name: 'leaf', depends: ['middle'] },
      { name: 'base', depends: [] },
      { name: 'middle', depends: ['base'] },
    ]
    expect(topoSortModules(modules).map((m) => m.name)).toEqual(['base', 'middle', 'leaf'])
  })

  it('orders a diamond graph: base first, top last, left/right by name between them', () => {
    const modules = [
      { name: 'top', depends: ['left', 'right'] },
      { name: 'right', depends: ['base'] },
      { name: 'left', depends: ['base'] },
      { name: 'base', depends: [] },
    ]
    expect(topoSortModules(modules).map((m) => m.name)).toEqual(['base', 'left', 'right', 'top'])
  })

  it('breaks ties by name when there is no ordering relation', () => {
    const modules = [{ name: 'b', depends: [] }, { name: 'a', depends: [] }]
    expect(topoSortModules(modules).map((m) => m.name)).toEqual(['a', 'b'])
  })

  it('a depends entry naming a module outside this discovery pass is not an error', () => {
    const modules = [{ name: 'solo', depends: ['not-discovered'] }]
    expect(() => topoSortModules(modules)).not.toThrow()
    expect(topoSortModules(modules).map((m) => m.name)).toEqual(['solo'])
  })

  it('a dependency cycle is a build error naming the chain', () => {
    const modules = [
      { name: 'a', depends: ['b'] },
      { name: 'b', depends: ['a'] },
    ]
    expect(() => topoSortModules(modules)).toThrowError(/dependency cycle: a -> b -> a/)
  })
})

describe('discoverModuleViews — dependency ordering', () => {
  it('registers a diamond depends graph in topological order, not alphabetical', () => {
    // Alphabetically this would be base, left, right, top — same result here,
    // so also prove the NON-alphabetical case below.
    writeDependentModule(repo, 'zzz-base', [])
    writeDependentModule(repo, 'aaa-dependent', ['zzz-base'])
    const names = discoverModuleViews(repo, readConfig(repo)).map((m) => m.name)
    // Alphabetically 'aaa-dependent' would sort BEFORE 'zzz-base' — topological
    // order must still put the dependency first regardless.
    expect(names.indexOf('zzz-base')).toBeLessThan(names.indexOf('aaa-dependent'))
  })

  it('a cycle across real module.json files fails discovery with an actionable message', () => {
    writeDependentModule(repo, 'cyc-a', ['cyc-b'])
    writeDependentModule(repo, 'cyc-b', ['cyc-a'])
    expect(() => discoverModuleViews(repo, readConfig(repo))).toThrowError(/dependency cycle/)
  })
})
