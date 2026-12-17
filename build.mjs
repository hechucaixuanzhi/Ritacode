import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { build } from 'esbuild'
import { mkdirSync, copyFileSync, cpSync } from 'node:fs'
mkdirSync('dist', { recursive: true })
if (process.platform === 'win32') {
  cpSync('node_modules/playwright-core', 'dist/validation/playwright-core', {recursive:true})
  copyFileSync('node_modules/@deno/win32-x64/deno.exe','dist/validation/deno.exe')
  const digest = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
  const framework = join(process.env.SystemRoot || 'C:/Windows', 'Microsoft.NET/Framework64/v4.0.30319')
  for (const tool of ['quotaWindow', 'desktopTask', 'dictation']) {
    const helper = 'dist/' + tool + '.exe',
      fingerprint = 'dist/' + tool + '.sha256'
    const codeHash = digest('src/' + tool + '.cs')
    if (
      !existsSync(helper) ||
      !existsSync(fingerprint) ||
      readFileSync(fingerprint, 'utf8') !== codeHash + ' ' + digest(helper)
    ) {
      execFileSync(
        join(framework, 'csc.exe'),
        [
          '/nologo',
          '/target:exe',
          '/optimize+',
          '/codepage:65001',
          ...(tool === 'dictation' ? ['/reference:' + join(process.env.SystemRoot || 'C:/Windows',
            'Microsoft.NET/assembly/GAC_MSIL/System.Speech/v4.0_4.0.0.0__31bf3856ad364e35/System.Speech.dll')] : []),
          ...['WindowsBase', 'UIAutomationTypes', 'UIAutomationClient'].map(
            (n) => '/reference:' + join(framework, 'WPF', n + '.dll'),
          ),
          '/out:' + helper,
          join('src', tool + '.cs'),
        ],
        { windowsHide: true, stdio: 'inherit' },
      )
      writeFileSync(fingerprint, codeHash + ' ' + digest(helper))
    }
  }
  const source = digest('src/processHost.cs'),
    stamp = 'dist/processHost.sha256'
  const binary = join('dist', 'processHost.exe')
  if (
    !existsSync(binary) ||
    !existsSync(stamp) ||
    readFileSync(stamp, 'utf8') !== source + ' ' + digest(binary)
  ) {
    execFileSync(
      join(process.env.SystemRoot || 'C:/Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
      [
        '/nologo',
        '/target:exe',
        '/optimize+',
        '/out:' + join('dist', 'processHost.exe'),
        join('src', 'processHost.cs'),
      ],
      { windowsHide: true, stdio: 'inherit' },
    )
    writeFileSync(stamp, source + ' ' + digest(binary))
  }
}
await Promise.all(
  ['main', 'preload', 'service', 'printClient', 'bridge-worker', 'bridge'].map((name) =>
    build({
      entryPoints: ['src/' + name + '.ts'],
      outfile: 'dist/' + name + '.cjs',
      bundle: true,
      platform: 'node',
      // jsonc-parser's UMD wrapper uses runtime relative requires outside the bundle.
      mainFields: ['module', 'main'],
      target: 'node24',
      external: ['electron'],
      format: 'cjs',
    }),
  ),
)
await build({
  entryPoints: ['ui/entry.tsx'],
  outfile: 'dist/app.js',
  bundle: true,
  minify: true,
  platform: 'browser',
  target: 'chrome140',
  define: { 'process.env.NODE_ENV': '"production"' },
})
for (const [a, b] of [
  ['ui/index.html', 'index.html'],
  ['ui/icon.svg', 'icon.svg'],
  ['tests/fake.mjs', 'fake.mjs'],
  ['src/app-icons.ps1', 'app-icons.ps1'],
  ['src/profile-runtime.cjs', 'profile-runtime.cjs'],
])
  copyFileSync(a, 'dist/' + b)
import { Resvg } from '@resvg/resvg-js'
import pngToIco from 'png-to-ico'
const icon = new Resvg(readFileSync('ui/icon.svg')).render().asPng()
writeFileSync('dist/icon.png', icon)
writeFileSync('dist/icon.ico', await pngToIco(icon))
