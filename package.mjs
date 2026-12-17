import { cpSync, existsSync, mkdirSync, writeFileSync, readFileSync, renameSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { rcedit } from 'rcedit'
const dest = resolve('release/Ritacode'),
  app = join(dest, 'resources/app')
const { name, version, productName, main } = JSON.parse(readFileSync('package.json', 'utf8'))
mkdirSync(dest, { recursive: true })
if (!existsSync(join(dest, 'Ritacode.exe'))) {
  cpSync('node_modules/electron/dist', dest, {
    recursive: true,
    filter: (p) => !p.endsWith('default_app.asar'),
  })
  renameSync(join(dest, 'electron.exe'), join(dest, 'Ritacode.exe'))
}
mkdirSync(app, { recursive: true })
cpSync('dist', join(app, 'dist'), { recursive: true })
cpSync('native', join(app, 'native'), {
  recursive: true,
  filter: (p) => !p.split(/[\\/]/).includes('.bin'),
})
writeFileSync(join(app, 'package.json'), JSON.stringify({ name, version, productName, main }))
await rcedit(join(dest, 'Ritacode.exe'), {
  icon: resolve('dist/icon.ico'),
  'version-string': {
    ProductName: productName,
    FileDescription: productName,
    OriginalFilename: 'Ritacode.exe',
    InternalName: productName,
  },
  'file-version': version,
  'product-version': version,
})
console.log(join(dest, 'Ritacode.exe'))
