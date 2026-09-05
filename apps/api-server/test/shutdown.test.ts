import { createServer } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { LoggerLike } from '../src/lib/logger'
import { registerGracefulShutdown } from '../src/lib/shutdown'

function createNoopLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } satisfies LoggerLike
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('registerGracefulShutdown', () => {
  it('触发后依次关闭 HTTP 服务与外部资源，并以退出码 0 结束', async () => {
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as unknown as typeof process.exit)
    const logger = createNoopLogger()
    const onClose = vi.fn().mockResolvedValue(undefined)

    const server = createServer((_req, res) => {
      res.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, resolve))

    const trigger = registerGracefulShutdown(server, {
      name: 'test-service',
      onClose,
      logger,
      forceExitAfterMs: 5_000,
    })
    trigger('SIGTERM')

    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0))

    expect(logger.info).toHaveBeenCalledWith(
      'shutdown_started',
      expect.objectContaining({ service: 'test-service', signal: 'SIGTERM' }),
    )
    expect(logger.info).toHaveBeenCalledWith(
      'shutdown_completed',
      expect.objectContaining({ service: 'test-service' }),
    )
    expect(server.listening).toBe(false)
  })

  it('重复触发只执行一次关闭流程', async () => {
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as unknown as typeof process.exit)
    const logger = createNoopLogger()
    const server = createServer()

    const trigger = registerGracefulShutdown(server, {
      name: 'test-service',
      onClose: vi.fn(),
      logger,
    })
    trigger('SIGINT')
    trigger('SIGINT')

    const startedCalls = logger.info.mock.calls.filter(
      ([message]) => message === 'shutdown_started',
    )
    expect(startedCalls).toHaveLength(1)

    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0))
  })
})
