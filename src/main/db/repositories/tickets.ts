import { getDb, nowIso } from '../connection'
import { buildUpdate, newId } from '../utils'
import { detachTicketAttachments, listAttachmentsForTicket } from './messages'
import type { TicketCategory, TicketStatus } from '@shared/constants'
import type {
  MessageAttachment,
  Ticket,
  TicketAuthorType,
  TicketComment,
  TicketDetail,
} from '@shared/types'

interface TicketRow {
  id: string
  project_id: string
  number: number
  title: string
  description: string | null
  status: TicketStatus
  category: TicketCategory
  assigned_agent_id: string | null
  goal_id: number | null
  external_id: string | null
  epic_id: string | null
  guidelines_document_id: string | null
  sort_order: number
  created_at: string
  updated_at: string
}

interface TicketCommentRow {
  id: string
  ticket_id: string
  author_type: TicketAuthorType
  agent_id: string | null
  content: string
  created_at: string
}

function toTicket(row: TicketRow): Ticket {
  return {
    id: row.id,
    projectId: row.project_id,
    number: row.number,
    title: row.title,
    description: row.description,
    status: row.status,
    category: row.category,
    assignedAgentId: row.assigned_agent_id,
    goalId: row.goal_id,
    externalId: row.external_id,
    epicId: row.epic_id,
    guidelinesDocumentId: row.guidelines_document_id,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toComment(row: TicketCommentRow): TicketComment {
  return {
    id: row.id,
    ticketId: row.ticket_id,
    authorType: row.author_type,
    agentId: row.agent_id,
    content: row.content,
    createdAt: row.created_at,
  }
}

export interface ListTicketsFilter {
  projectId: string
  status?: TicketStatus
  category?: TicketCategory
  assignedAgentId?: string | null
  goalId?: number | null
  /**
   * Blendet Tickets aus, deren Vorhaben archiviert ist — das ist die Sicht der Oberfläche.
   * Tickets ohne Vorhaben sind nie betroffen; sie gehören niemandem, der sie wegräumen
   * könnte. Die Engine und die MCP-Werkzeuge setzen das nicht: Wer ein Vorhaben
   * wiederherstellt oder abarbeitet, muss dessen Tickets sehen.
   */
  excludeArchivedGoals?: boolean
}

export function listTickets(filter: ListTicketsFilter): Ticket[] {
  const conditions = ['project_id = ?']
  const values: unknown[] = [filter.projectId]

  if (filter.status !== undefined) {
    conditions.push('status = ?')
    values.push(filter.status)
  }
  if (filter.category !== undefined) {
    conditions.push('category = ?')
    values.push(filter.category)
  }
  if (filter.assignedAgentId !== undefined) {
    if (filter.assignedAgentId === null) {
      conditions.push('assigned_agent_id IS NULL')
    } else {
      conditions.push('assigned_agent_id = ?')
      values.push(filter.assignedAgentId)
    }
  }
  if (filter.goalId !== undefined) {
    if (filter.goalId === null) {
      conditions.push('goal_id IS NULL')
    } else {
      conditions.push('goal_id = ?')
      values.push(filter.goalId)
    }
  }

  if (filter.excludeArchivedGoals) {
    conditions.push(
      `(goal_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM goals g WHERE g.id = tickets.goal_id AND g.archived_at IS NOT NULL
        ))`,
    )
  }

  return getDb()
    .prepare<unknown[], TicketRow>(
      `SELECT * FROM tickets WHERE ${conditions.join(' AND ')} ORDER BY sort_order, number`,
    )
    .all(...values)
    .map(toTicket)
}

/**
 * Die Tickets eines Vorhabens, ohne Projekt-ID und ohne Archivfilter. Das Archiv und das
 * endgültige Löschen brauchen genau diese Menge — dort ist das Vorhaben ja archiviert.
 */
export function listTicketsForGoal(goalId: number): Ticket[] {
  return getDb()
    .prepare<[number], TicketRow>(
      'SELECT * FROM tickets WHERE goal_id = ? ORDER BY sort_order, number',
    )
    .all(goalId)
    .map(toTicket)
}

export function getTicket(id: string): Ticket | null {
  const row = getDb().prepare<[string], TicketRow>('SELECT * FROM tickets WHERE id = ?').get(id)
  return row ? toTicket(row) : null
}

export function getTicketByNumber(projectId: string, number: number): Ticket | null {
  const row = getDb()
    .prepare<[string, number], TicketRow>(
      'SELECT * FROM tickets WHERE project_id = ? AND number = ?',
    )
    .get(projectId, number)
  return row ? toTicket(row) : null
}

export function getTicketByExternalId(projectId: string, externalId: string): Ticket | null {
  const row = getDb()
    .prepare<[string, string], TicketRow>(
      'SELECT * FROM tickets WHERE project_id = ? AND external_id = ?',
    )
    .get(projectId, externalId)
  return row ? toTicket(row) : null
}

export function getTicketDetail(id: string): TicketDetail | null {
  const ticket = getTicket(id)
  if (!ticket) return null
  return {
    ...ticket,
    comments: listTicketComments(id),
    dependencies: listDependencies(id),
    dependents: listDependents(id),
    attachments: listAttachmentsForTicket(id),
    inheritedAttachments: listInheritedAttachments(ticket),
  }
}

/**
 * Die einzige Stelle, an der die Vererbungsregel steht: Ein Teilticket erbt die Dateien, die
 * am Epic seines Vorhabens hängen. Dort liegen die vorgegebenen Entwürfe, während das Ticket,
 * das sie umsetzen soll, meist keinen eigenen Anhang hat.
 *
 * Sie wird von zwei Seiten gebraucht — vom Worker-Prompt und von der Oberfläche —, und beide
 * müssen dieselbe Antwort bekommen: Nur so kann der Nutzer am Ticket ablesen, was der Agent
 * tatsächlich vorgelegt bekommt. Deshalb gibt es hier keine zweite Fassung.
 *
 * Übernommen wird nur der Verweis, nicht die Datei: Was schon am Ticket selbst hängt, steht
 * nicht zweimal da. Ein Epic erbt nichts — es ist selbst die Quelle.
 */
export function listInheritedAttachments(ticket: Ticket): MessageAttachment[] {
  if (ticket.category === 'epic' || ticket.goalId === null) return []

  const epics = listTickets({
    projectId: ticket.projectId,
    goalId: ticket.goalId,
    category: 'epic',
  })
  if (epics.length === 0) return []

  const seen = new Set(listAttachmentsForTicket(ticket.id).map((entry) => entry.relativePath))
  const inherited: MessageAttachment[] = []
  for (const epic of epics) {
    if (epic.id === ticket.id) continue
    for (const attachment of listAttachmentsForTicket(epic.id)) {
      if (seen.has(attachment.relativePath)) continue
      seen.add(attachment.relativePath)
      inherited.push(attachment)
    }
  }
  return inherited
}

export function nextTicketNumber(projectId: string): number {
  const row = getDb()
    .prepare<[string], { next: number | null }>(
      'SELECT MAX(number) + 1 AS next FROM tickets WHERE project_id = ?',
    )
    .get(projectId)
  return row?.next ?? 1
}

export interface CreateTicketInput {
  projectId: string
  title: string
  description?: string | null
  status?: TicketStatus
  category?: TicketCategory
  assignedAgentId?: string | null
  goalId?: number | null
  externalId?: string | null
  epicId?: string | null
  guidelinesDocumentId?: string | null
  sortOrder?: number
}

export function createTicket(input: CreateTicketInput): Ticket {
  const id = newId()
  const now = nowIso()
  const db = getDb()
  const insert = db.transaction((): void => {
    const number = nextTicketNumber(input.projectId)
    db.prepare(
      `INSERT INTO tickets (id, project_id, number, title, description, status, category,
                            assigned_agent_id, goal_id, external_id, epic_id,
                            guidelines_document_id, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.projectId,
      number,
      input.title,
      input.description ?? null,
      input.status ?? 'open',
      input.category ?? 'task',
      input.assignedAgentId ?? null,
      input.goalId ?? null,
      input.externalId ?? null,
      input.epicId ?? null,
      input.guidelinesDocumentId ?? null,
      input.sortOrder ?? number,
      now,
      now,
    )
  })
  insert()
  return getTicket(id)!
}

export interface UpdateTicketInput {
  title?: string
  description?: string | null
  status?: TicketStatus
  category?: TicketCategory
  assignedAgentId?: string | null
  goalId?: number | null
  externalId?: string | null
  epicId?: string | null
  guidelinesDocumentId?: string | null
  sortOrder?: number
}

export function updateTicket(id: string, patch: UpdateTicketInput): Ticket {
  const { clause, values } = buildUpdate({
    title: patch.title,
    description: patch.description,
    status: patch.status,
    category: patch.category,
    assigned_agent_id: patch.assignedAgentId,
    goal_id: patch.goalId,
    external_id: patch.externalId,
    epic_id: patch.epicId,
    guidelines_document_id: patch.guidelinesDocumentId,
    sort_order: patch.sortOrder,
  })
  if (clause) {
    getDb()
      .prepare(`UPDATE tickets SET ${clause}, updated_at = ? WHERE id = ?`)
      .run(...values, nowIso(), id)
  }
  const ticket = getTicket(id)
  if (!ticket) throw new Error(`Ticket ${id} existiert nicht`)
  return ticket
}

export interface DeleteTicketsResult {
  removed: number
  /** `relative_path` der Anhänge, deren Dateien der Aufrufer noch von der Platte räumen muss. */
  attachmentPaths: string[]
}

export function deleteTicket(id: string): DeleteTicketsResult {
  return deleteTickets([id])
}

/**
 * Löscht mehrere Tickets in einer einzigen Transaktion und meldet, wie viele Zeilen wirklich
 * verschwunden sind. Unbekannte IDs treffen einfach nichts. Die Anhänge fallen in derselben
 * Transaktion mit; ihre Dateien räumt der Aufrufer weg, denn das Dateisystem kennt kein Rollback.
 */
export function deleteTickets(ids: string[]): DeleteTicketsResult {
  if (ids.length === 0) return { removed: 0, attachmentPaths: [] }
  const db = getDb()
  const statement = db.prepare('DELETE FROM tickets WHERE id = ?')
  const removeAll = db.transaction((): DeleteTicketsResult => {
    const attachmentPaths = detachTicketAttachments(ids)
    let removed = 0
    for (const id of ids) removed += statement.run(id).changes
    return { removed, attachmentPaths }
  })
  return removeAll()
}

// --- Kommentare -------------------------------------------------------------

export function listTicketComments(ticketId: string): TicketComment[] {
  return getDb()
    .prepare<[string], TicketCommentRow>(
      'SELECT * FROM ticket_comments WHERE ticket_id = ? ORDER BY created_at, rowid',
    )
    .all(ticketId)
    .map(toComment)
}

export interface AddTicketCommentInput {
  ticketId: string
  authorType: TicketAuthorType
  agentId?: string | null
  content: string
}

export function addTicketComment(input: AddTicketCommentInput): TicketComment {
  const id = newId()
  getDb()
    .prepare(
      `INSERT INTO ticket_comments (id, ticket_id, author_type, agent_id, content, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(id, input.ticketId, input.authorType, input.agentId ?? null, input.content, nowIso())
  const row = getDb()
    .prepare<[string], TicketCommentRow>('SELECT * FROM ticket_comments WHERE id = ?')
    .get(id)
  return toComment(row!)
}

export function getTicketComment(id: string): TicketComment | null {
  const row = getDb()
    .prepare<[string], TicketCommentRow>('SELECT * FROM ticket_comments WHERE id = ?')
    .get(id)
  return row ? toComment(row) : null
}

export function deleteTicketComment(id: string): number {
  return getDb().prepare('DELETE FROM ticket_comments WHERE id = ?').run(id).changes
}

/**
 * Räumt alle Kommentare eines Tickets in einer Transaktion und meldet die Zahl der Zeilen.
 * An Kommentaren hängen keine Anhänge — `attachments` verweist nur auf `messages` und
 * `tickets` —, es bleibt also nichts auf der Platte zurück.
 */
export function deleteTicketComments(ticketId: string): number {
  const db = getDb()
  const clear = db.transaction(
    (): number => db.prepare('DELETE FROM ticket_comments WHERE ticket_id = ?').run(ticketId).changes,
  )
  return clear()
}

// --- Abhängigkeiten ---------------------------------------------------------

export function listDependencies(ticketId: string): string[] {
  return getDb()
    .prepare<[string], { depends_on_id: string }>(
      'SELECT depends_on_id FROM ticket_dependencies WHERE ticket_id = ?',
    )
    .all(ticketId)
    .map((row) => row.depends_on_id)
}

export function listDependents(ticketId: string): string[] {
  return getDb()
    .prepare<[string], { ticket_id: string }>(
      'SELECT ticket_id FROM ticket_dependencies WHERE depends_on_id = ?',
    )
    .all(ticketId)
    .map((row) => row.ticket_id)
}

export function setTicketDependencies(ticketId: string, dependsOn: string[]): void {
  const db = getDb()
  const replace = db.transaction(() => {
    db.prepare('DELETE FROM ticket_dependencies WHERE ticket_id = ?').run(ticketId)
    const insert = db.prepare(
      'INSERT OR IGNORE INTO ticket_dependencies (ticket_id, depends_on_id) VALUES (?, ?)',
    )
    for (const dependencyId of dependsOn) {
      if (dependencyId === ticketId) continue
      insert.run(ticketId, dependencyId)
    }
  })
  replace()
}

/** Tickets, deren Abhängigkeiten alle erledigt sind — der Goal-Loop wählt daraus. */
export function listUnblockedTickets(projectId: string, status: TicketStatus = 'open'): Ticket[] {
  return getDb()
    .prepare<[string, TicketStatus], TicketRow>(
      `SELECT t.* FROM tickets t
        WHERE t.project_id = ? AND t.status = ?
          AND NOT EXISTS (
            SELECT 1 FROM ticket_dependencies d
              JOIN tickets dep ON dep.id = d.depends_on_id
             WHERE d.ticket_id = t.id AND dep.status <> 'done'
          )
        ORDER BY t.sort_order, t.number`,
    )
    .all(projectId, status)
    .map(toTicket)
}
