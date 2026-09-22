import { spawn } from 'node:child_process'

/**
 * 受控命令执行（Phase 6.8 P1-2）：
 * 仅接受**预解析的 argv 数组**（file + args），`shell: false` 永不开启——
 * 不存在字符串拼接命令面；调用方（重建接收端）的命令来自运维 env 常量，
 * 且已通过 SHELL_META 白名单校验，请求内容不参与 argv。
 */
export function runArgv(
  file: string,
  args: readonly string[],
  options: { timeoutMs: number; onStderr?: (chunk: string) => void },
): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(file, [...args], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    const timer = setTimeout(() => child.kill(), options.timeoutMs)
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString()
      stderr = (stderr + text).slice(0, 2000)
      options.onStderr?.(text)
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      stderr = (stderr + `\n[spawn error] ${err.message}`).slice(0, 2000)
      resolve({ code: -1, stderr })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stderr })
    })
  })
}
