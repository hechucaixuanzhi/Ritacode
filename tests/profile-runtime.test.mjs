import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'

for (const client of ['minimax', 'pi']) {
  test(client + ' preserves read-only profile lookups and redirects only runtime metadata', () => {
    mkdirSync('.local', { recursive: true })
    const root = mkdtempSync(resolve('.local/test-profile-'))
    const profile = join(root, 'native'),
      privatePath = join(root, 'local-state'),
      temp = join(root, 'tmp')
    for (const dir of [profile, privatePath, temp, join(profile, 'v2')]) mkdirSync(dir)
    writeFileSync(join(profile, 'v2', 'note'), 'existing')
    writeFileSync(join(profile, 'test.json'), 'fixture')
    const sidecar = client === 'minimax' ? 'mcp-runtime-names.json.lock' : 'settings.json.lock'
    writeFileSync(join(profile, sidecar), 'native')
    writeFileSync(join(profile, 'plugin.lock'), 'unrelated')
    const env = {
      ...process.env,
      TEMP: temp,
      RITACODE_PROFILE_CLIENT: client,
      RITACODE_PROFILE_RUNTIME: privatePath,
      PI_CODING_AGENT_DIR: profile,
      MINIMAX_DATA_DIR: profile,
    }
    const result = spawnSync(
      process.execPath,
      [
        '--require',
        resolve('dist/profile-runtime.cjs'),
        '--input-type=module',
        '-e',
        `
      import {mkdir,readFile,writeFile,rmdir} from 'node:fs/promises'
      import fs from 'node:fs'
      import path from 'node:path'
      import assert from 'node:assert/strict'
      import { Worker } from 'node:worker_threads'
      const root=process.env.MINIMAX_DATA_DIR
      assert.equal(await readFile(path.join(root,'test.json'),'utf8'),'fixture')
      assert.equal(process.env.RITACODE_PROFILE_RUNTIME,undefined)
      assert.equal(await readFile(path.join(root,'plugin.lock'),'utf8'),'unrelated')
      const l=path.join(root,'${sidecar}')
      assert.equal(fs.existsSync(l),false)
      await mkdir(l)
      assert.ok(fs.statSync(l).isDirectory())
      await rmdir(l)
      fs.writeFileSync(l,'private')
      assert.equal(await readFile(l,'utf8'),'private')
      const nested=path.join(root,'v2','note')
      if('${client}'==='minimax')await writeFile(nested,'isolated')
      else assert.equal(await readFile(nested,'utf8'),'existing')
      await writeFile(path.join(process.env.TEMP,'test.lock'),'outside')
      assert.ok(fs.realpathSync.native(root))
      // MiniMax's tool runner starts a Node worker, inheriting --require even
      // when the SDK has deliberately supplied a clean worker environment.
      for(const options of [{},{env:{}}]){
        const worker=new Worker(\`import fs from 'node:fs'
          import path from 'node:path'
          import assert from 'node:assert/strict'
          import {workerData} from 'node:worker_threads'
          const {root,sidecar,mini} = workerData
          assert.equal(process.env.RITACODE_PROFILE_RUNTIME,undefined)
          assert.equal(process.env.RITACODE_PROFILE_CLIENT,undefined)
          assert.equal(fs.readFileSync(path.join(root,sidecar),'utf8'),'private')
          if(mini) {
            const target=path.join(root,'v2','note')
            assert.equal(fs.readFileSync(target,'utf8'),'isolated')
            fs.writeFileSync(target,'isolated')
          }
        \`,{...options,eval:true,workerData:{root,sidecar:'${sidecar}',mini:'${client}'==='minimax'}})
        await new Promise((done,fail)=>{
          worker.once('error',fail)
          worker.once('exit',code=>code===0?done():fail(Error('worker exit '+code)))
        })
      }
    `,
      ],
      { env, windowsHide: true, encoding: 'utf8', timeout: 8000 },
    )
    assert.equal(result.status, 0, result.stderr)
    assert.equal(readFileSync(join(profile, sidecar), 'utf8'), 'native')
    assert.equal(readFileSync(join(profile, 'v2', 'note'), 'utf8'), 'existing')
    assert.equal(readFileSync(join(privatePath, sidecar), 'utf8'), 'private')
    assert.equal(readFileSync(join(temp, 'test.lock'), 'utf8'), 'outside')
    if (client === 'minimax')
      assert.equal(readFileSync(join(privatePath, 'v2', 'note'), 'utf8'), 'isolated')
    else assert.deepEqual(readdirSync(privatePath), [sidecar])
  })
}
