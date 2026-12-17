import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge } from './types.ts'
const api: Bridge = {
  invoke: async (a) => {
    const r = await ipcRenderer.invoke('ritacode:action', a)
    if (r.error) throw Error(r.error)
    return r.value
  },
  listen: (f) => {
    const cb = (_: unknown, s: any) => f(s)
    ipcRenderer.on('ritacode:state', cb)
    return () => {
      ipcRenderer.removeListener('ritacode:state', cb)
    }
  },
}
contextBridge.exposeInMainWorld('rita', api)
