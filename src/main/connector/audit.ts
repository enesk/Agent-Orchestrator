import { scopedLogger } from '../Logger'

/**
 * Jeder Aufruf über den claude.ai-Konnektor landet im Protokoll der App — mit Zeit, Werkzeug,
 * Projekt und Ergebnis. Das Geheimnis kommt hier nie vorbei; protokolliert wird nur, was Enes
 * im Protokollfenster lesen können soll.
 */
const log = scopedLogger('connector')

export type ConnectorOutcome = 'ok' | 'abgelehnt' | 'fehler'

export interface ConnectorCall {
  at: string
  tool: string
  project: string | null
  outcome: ConnectorOutcome
  detail: string | null
}

let callCount = 0
let lastCall: ConnectorCall | null = null
const listeners = new Set<() => void>()

export function recordCall(
  tool: string,
  project: string | null,
  outcome: ConnectorOutcome,
  detail?: string,
): void {
  callCount += 1
  lastCall = { at: new Date().toISOString(), tool, project, outcome, detail: detail ?? null }

  const data = { tool, project, outcome, ...(detail ? { detail } : {}) }
  if (outcome === 'ok') log.info('Aufruf über claude.ai', data)
  else log.warn('Aufruf über claude.ai', data)

  for (const listener of listeners) listener()
}

/** Wird vom Server benutzt, um den Status in der Oberfläche nachzuziehen. */
export function onCall(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function callStats(): { callCount: number; lastCall: ConnectorCall | null } {
  return { callCount, lastCall }
}

export function resetStats(): void {
  callCount = 0
  lastCall = null
}
