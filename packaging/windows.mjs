// Run after npm ci and npm run build in a clean Windows checkout.
// Do not package private native clients or files from an existing install.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const app = 'release/Ritacode'
const version = JSON.parse(fs.readFileSync('package.json')).version
assert.match(version, /^\d+\.\d+\.\d+$/)
assert.equal(process.platform, 'win32')
assert.equal(process.arch, 'x64')
assert.deepEqual(fs.readdirSync('native').sort(), ['package-lock.json','package.json'])
assert(!fs.existsSync(app), 'Use a clean release directory')
await import('../package.mjs')
fs.copyFileSync('LICENSE',app+'/LICENSE-Ritacode.txt')
fs.copyFileSync('packaging/DENO-LICENSE.txt',app+'/LICENSE-Deno.txt')
const notices = []
const packages = JSON.parse(fs.readFileSync('package-lock.json')).packages
for (const dir of Object.keys(packages).sort()) {
  if (!dir || !fs.existsSync(dir)) continue
  for(const name of fs.readdirSync(dir).filter(n=>/^(license|licence|copying|notice)(\.|$)/i.test(n))){
    const entry = path.join(dir,name)
    if (fs.statSync(entry).isFile()) notices.push(dir+' / '+name+'\n'+fs.readFileSync(entry,'utf8'))
  }
}
fs.writeFileSync(app+'/THIRD-PARTY-NOTICES.txt',notices.join('\n\n'))
const manifest=[]
for (const name of fs.readdirSync(app,{recursive:true}).sort().reverse()) {
  const stat=fs.lstatSync(path.join(app,name))
  assert(!stat.isSymbolicLink() && !/["$\r\n]/.test(name))
  manifest.push((stat.isDirectory()?'RMDir':'Delete')+' "$INSTDIR\\'+name+'"')
}
fs.writeFileSync('release/files.nsh',manifest.join('\r\n'))
execFileSync(process.env.MAKENSIS || 'makensis.exe',['/V2','/INPUTCHARSET','UTF8','/DVERSION='+version,'packaging/windows.nsi'],{stdio:'inherit',windowsHide:true})
