import { listProjectAgents } from '../db/repositories/agents'
import { listProjects } from '../db/repositories/projects'
import { getTicketByExternalId, getTicketByNumber } from '../db/repositories/tickets'
import type { Project, Ticket } from '@shared/types'

/**
 * Projekt und Agent aus dem, was in einem Chat auf claude.ai steht: ein Name oder eine
 * Kennung, Groß- und Kleinschreibung gleichgültig. Gemeinsam genutzt von allen Werkzeugen
 * des Konnektors — eine zweite Auflösung mit anderer Toleranz wäre eine zweite Wahrheit
 * darüber, welches Projekt gemeint ist.
 */

/** Kennung oder Name, Groß- und Kleinschreibung gleichgültig. Mehrdeutiges wird abgelehnt. */
export function resolveProject(raw: string): { project: Project } | { error: string } {
  const needle = raw.trim().toLowerCase()
  const all = listProjects()
  if (needle === '') return { error: 'Bitte ein Projekt angeben (Kennung oder Name).' }

  const byId = all.find((project) => project.id.toLowerCase() === needle)
  if (byId) return { project: byId }

  const byName = all.filter((project) => project.name.toLowerCase() === needle)
  if (byName.length === 1) return { project: byName[0]! }
  if (byName.length > 1) {
    return {
      error:
        `Es gibt mehrere Projekte mit dem Namen „${raw}". Nimm die Kennung: ` +
        byName.map((project) => project.id).join(', '),
    }
  }

  const known = all.map((project) => `${project.name} (${project.id})`).join('; ') || '—'
  return { error: `Kein Projekt „${raw}". Vorhanden: ${known}` }
}

export interface AgentChoice {
  id: string | null
  label: string
  error?: string
}

export function resolveAgent(projectId: string, raw: string | undefined): AgentChoice {
  if (raw === undefined || raw.trim() === '') return { id: null, label: 'unzugewiesen' }

  const needle = raw.trim().toLowerCase()
  const agents = listProjectAgents(projectId)
  const match = agents.find(
    (agent) =>
      agent.mentionKey.toLowerCase() === needle ||
      agent.mentionKey.replace(/^@/, '').toLowerCase() === needle ||
      agent.name.toLowerCase() === needle,
  )
  if (match) return { id: match.id, label: `${match.name} (${match.mentionKey})` }

  const known = agents.map((agent) => `${agent.name} ${agent.mentionKey}`).join('; ') || '—'
  return {
    id: null,
    label: 'unzugewiesen',
    error: `Kein Agent „${raw}" in diesem Projekt. Vorhanden: ${known}`,
  }
}

export function resolveTicket(
  projectId: string,
  reference: number | string,
): { ticket: Ticket } | { error: string } {
  if (typeof reference === 'number') {
    const byNumber = getTicketByNumber(projectId, reference)
    return byNumber
      ? { ticket: byNumber }
      : { error: `In diesem Projekt gibt es kein Ticket #${reference}.` }
  }

  const raw = reference.trim()
  const asNumber = /^#?\d+$/.test(raw) ? Number.parseInt(raw.replace('#', ''), 10) : null
  if (asNumber !== null) {
    const byNumber = getTicketByNumber(projectId, asNumber)
    if (byNumber) return { ticket: byNumber }
  }

  const byExternal = getTicketByExternalId(projectId, raw)
  if (byExternal) return { ticket: byExternal }

  return {
    error:
      `Kein Ticket „${reference}" in diesem Projekt — weder als Nummer noch als Kennung aus ` +
      'der Importdatei. Importiere das Set zuerst, oder nimm eine Nummer aus der Antwort von ' +
      '`import_ticket_set`.',
  }
}
