import { spawn } from 'node:child_process'
import { join } from 'node:path'

export function dictation(root: string, launch = spawn) {
  let current: { id: string; stop: () => Promise<string>; cancel: () => void } | undefined
  const cancel = () => current?.cancel()
  function start(id: string) {
    if (current) throw Error('已有语音输入正在进行')
    const child = launch(join(root, 'dist', 'dictation.exe'), [], {
      windowsHide: true,
      shell: false,
      stdio: 'pipe',
    })
    let output = '',
      ready = false,
      stopping = false,
      done = false
    let notify!: (message: string) => void, finish!: (text: string) => void
    const started = new Promise<string>((resolve) => {
      notify = resolve
    })
    const ended = new Promise<string>((resolve) => {
      finish = resolve
    })
    let deadline = setTimeout(() => end('语音识别启动超时'), 10000)
    function end(error = '') {
      if (done) return
      done = true
      clearTimeout(deadline)
      if (current?.id === id) current = undefined
      if (child.exitCode === null && !child.killed) child.kill()
      notify(error)
      finish(error ? '' : output.slice(5).trim())
    }
    current = {
      id,
      cancel: () => end('语音输入已取消'),
      stop: () => {
        if (!stopping) {
          stopping = true
          clearTimeout(deadline)
          deadline = setTimeout(() => end('转录超时'), 8000)
          child.stdin.end('stop\n')
        }
        return ended
      },
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      if (done) return
      output += chunk
      if (output.length > 32000) return end('语音过长')
      if (!ready && /^ready\r?\n/.test(output)) {
        ready = true
        clearTimeout(deadline)
        deadline = setTimeout(() => end('录音超时'), 105000)
        notify('')
      }
    })
    child.stdin.on('error', () => end('麦克风已断开'))
    child.on('error', () => end('无法启动本地语音识别'))
    child.on('close', (code) =>
      end(
        code === 0 && ready && stopping
          ? ''
          : code === 3
            ? '请安装 Windows 中文语音识别包'
            : '请检查默认麦克风和 Windows 麦克风权限',
      ),
    )
    return started
  }
  return {
    cancel,
    async run(mode: 'start' | 'stop' | 'cancel', id: string) {
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw Error('无效的录音编号')
      if (mode === 'start') {
        const error = await start(id)
        if (error) throw Error(error)
        return
      }
      if (current?.id !== id) {
        if (mode === 'cancel') return
        throw Error('录音已结束，请重新录音')
      }
      if (mode === 'cancel') return cancel()
      if (mode !== 'stop') throw Error('无效的录音操作')
      const text = await current.stop()
      if (!text) throw Error('没听清，请靠近麦克风再试一次')
      return text
    },
  }
}
