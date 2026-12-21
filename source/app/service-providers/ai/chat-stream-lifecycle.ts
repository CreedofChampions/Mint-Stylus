export type ChatStreamEvent =
  | { delta: string }
  | { cancelled: true }
  | { done: true, text: string }
  | { error: string }

/**
 * Report one terminal outcome for a stream. A reader can still supply buffered
 * bytes after abort, so check this request's signal on both terminal paths.
 */
export async function completeChatStream (
  signal: AbortSignal,
  complete: (onDelta: (delta: string) => void) => Promise<string>,
  send: (event: ChatStreamEvent) => void
): Promise<string> {
  function cancelled (): string {
    send({ cancelled: true })
    return ''
  }

  try {
    const text = await complete(delta => {
      if (!signal.aborted) {
        send({ delta })
      }
    })
    if (signal.aborted) {
      return cancelled()
    }
    send({ done: true, text })
    return text
  } catch (err: unknown) {
    if (signal.aborted) {
      return cancelled()
    }
    send({ error: err instanceof Error ? err.message : String(err) })
    throw err
  }
}
