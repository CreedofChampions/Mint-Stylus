import { deepStrictEqual, rejects, strictEqual } from 'assert'
import { completeChatStream, type ChatStreamEvent } from 'source/app/service-providers/ai/chat-stream-lifecycle'

describe('AIProvider#chatStream cancellation', function () {
  function pendingStream () {
    const controller = new AbortController()
    const terminal = Promise.withResolvers<string>()
    const events: ChatStreamEvent[] = []
    let emit = (_delta: string): void => { throw new Error('Stream not started') }

    const result = completeChatStream(controller.signal, onDelta => {
      emit = onDelta
      emit('Partial')
      return terminal.promise
    }, event => { events.push(event) })

    return { controller, terminal, events, result, emit: (delta: string) => { emit(delta) } }
  }

  it('keeps only the pre-cancel partial when buffered data then fails', async function () {
    const { controller, terminal, events, result, emit } = pendingStream()
    controller.abort()
    emit(' stale')
    terminal.reject(new Error('late provider error'))
    strictEqual(await result, '')
    deepStrictEqual(events, [{ delta: 'Partial' }, { cancelled: true }])
  })

  it('does not announce completion when buffered data resolves after cancellation', async function () {
    const { controller, terminal, events, result, emit } = pendingStream()
    controller.abort()
    emit(' complete')
    terminal.resolve('Partial complete')
    strictEqual(await result, '')
    deepStrictEqual(events, [{ delta: 'Partial' }, { cancelled: true }])
  })

  it('does not cancel a different request', async function () {
    const blocked = pendingStream()
    const active = pendingStream()
    blocked.controller.abort()
    blocked.terminal.resolve('stale')
    active.terminal.reject(new Error('late provider error'))
    await rejects(active.result, { message: 'late provider error' })
    strictEqual(await blocked.result, '')
    deepStrictEqual(active.events, [{ delta: 'Partial' }, { error: 'late provider error' }])
    deepStrictEqual(blocked.events, [{ delta: 'Partial' }, { cancelled: true }])
  })

  it('does not treat the provider error text as cancellation', async function () {
    const { terminal, events, result } = pendingStream()
    terminal.reject(new Error('request cancelled'))
    await rejects(result, { message: 'request cancelled' })
    deepStrictEqual(events, [{ delta: 'Partial' }, { error: 'request cancelled' }])
  })

  it('still forwards all deltas and the text of a normal completion', async function () {
    const { terminal, events, result, emit } = pendingStream()
    emit(' complete')
    terminal.resolve('Partial complete')
    strictEqual(await result, 'Partial complete')
    deepStrictEqual(events, [{ delta: 'Partial' }, { delta: ' complete' }, { done: true, text: 'Partial complete' }])
  })
})
