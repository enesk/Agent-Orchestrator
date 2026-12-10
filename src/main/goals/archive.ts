import { removeAttachmentFolders } from '../app/attachments'
import { mainT } from '../app/settings'
import { nowIso, withTransaction } from '../db/connection'
import {
  countArchivedGoalContents,
  deleteGoal,
  getGoal,
  listArchivedGoals,
  updateGoal,
} from '../db/repositories/goals'
import { deleteTickets, listTicketsForGoal } from '../db/repositories/tickets'
import { emitEvent } from '../ipc/events'
import { scopedLogger } from '../Logger'
import { ACTIVE_GOAL_STATUSES } from '@shared/constants'
import { emitGoalChanged } from './context'
import type { ArchivedGoal, Goal, Ticket } from '@shared/types'

const log = scopedLogger('goals')

/**
 * Das Archiv: Ein abgeschlossenes Vorhaben verschwindet vom Ticketboard, bleibt aber hier
 * lesbar, bis der Nutzer es löscht. `archived_at` trägt diese Entscheidung — nicht `status`,
 * siehe Migration 012.
 */

export function listArchived(projectId: string): ArchivedGoal[] {
  const counts = countArchivedGoalContents(projectId)
  return listArchivedGoals(projectId).map((goal) => {
    const entry = counts.get(goal.id)
    const ticketCount = entry?.ticketCount ?? 0
    const doneCount = entry?.doneCount ?? 0
    return {
      goal,
      ticketCount,
      doneCount,
      openCount: ticketCount - doneCount,
      attachmentCount: entry?.attachmentCount ?? 0,
      commentCount: entry?.commentCount ?? 0,
    }
  })
}

/**
 * Die Tickets eines archivierten Vorhabens. `tickets.list` blendet genau sie aus, deshalb
 * führt der Weg ins Archiv hier vorbei.
 */
export function archivedTickets(goalId: number): Ticket[] {
  return listTicketsForGoal(goalId)
}

/**
 * Räumt ein Vorhaben vom Board weg. Ein laufendes wird abgewiesen: Seine Tickets werden
 * gerade bearbeitet, sie dürfen nicht unter den Agenten verschwinden.
 *
 * Offene Tickets hindern das Archivieren **nicht** — anders als bei der automatischen
 * Archivierung ist das hier eine ausdrückliche Entscheidung des Nutzers. Die Oberfläche
 * fragt vorher nach, wenn noch etwas offen ist.
 */
export function archive(goalId: number): Goal {
  const goal = requireGoal(goalId)
  if (goal.archivedAt) return goal
  if (ACTIVE_GOAL_STATUSES.includes(goal.status)) {
    throw new Error(mainT()('main.error.goalArchiveRunning'))
  }

  const archived = withTransaction(() => updateGoal(goalId, { archivedAt: nowIso() }))
  // Ein Archivwechsel ändert kein Ticket, nur ob das Board sie zeigt. Deshalb reicht
  // `goal.changed` — die Oberfläche hört dort ohnehin zu und räumt ihr Board selbst.
  emitGoalChanged(archived)
  log.info('Vorhaben archiviert', { goalId, status: archived.status })
  return archived
}

/** Holt ein Vorhaben zurück aufs Board. Der Status bleibt, wie er war. */
export function unarchive(goalId: number): Goal {
  const goal = requireGoal(goalId)
  if (!goal.archivedAt) return goal

  const restored = withTransaction(() => updateGoal(goalId, { archivedAt: null }))
  emitGoalChanged(restored)
  log.info('Vorhaben wiederhergestellt', { goalId })
  return restored
}

export interface PurgeResult {
  goalId: number
  tickets: number
  attachments: number
}

/**
 * Löscht ein archiviertes Vorhaben endgültig: Tickets, Kommentare, Abhängigkeiten, Anhänge
 * und die Dateien unter `userData/attachments`.
 *
 * Es gibt hier keine zweite Löschlogik: `deleteTickets` räumt Kommentare und Abhängigkeiten
 * über die Fremdschlüssel und löst die Anhänge mit `detachTicketAttachments` ab; die Dateien
 * nimmt `removeAttachmentFolders` danach von der Platte, weil das Dateisystem kein Rollback
 * kennt. `goal_log` fällt am Fremdschlüssel des Vorhabens mit.
 *
 * Nur aus dem Archiv heraus — ein Vorhaben, das noch auf dem Board steht, löscht niemand
 * aus Versehen über diesen Weg.
 */
export async function purge(goalId: number): Promise<PurgeResult> {
  const goal = requireGoal(goalId)
  if (!goal.archivedAt) throw new Error(mainT()('main.error.goalPurgeNotArchived'))

  const tickets = listTicketsForGoal(goalId)
  const ticketIds = tickets.map((ticket) => ticket.id)

  const { removed, attachmentPaths } = withTransaction(() => {
    const result = deleteTickets(ticketIds)
    deleteGoal(goalId)
    return result
  })
  await removeAttachmentFolders(attachmentPaths)

  if (ticketIds.length > 0) {
    emitEvent('ticket.changed', {
      projectId: goal.projectId,
      ticketId: ticketIds[0]!,
      ticketIds,
      action: 'removed',
    })
  }
  emitGoalChanged(goal, 'removed')

  log.info('Archiviertes Vorhaben gelöscht', {
    goalId,
    tickets: removed,
    attachments: attachmentPaths.length,
  })
  return { goalId, tickets: removed, attachments: attachmentPaths.length }
}

/**
 * Entscheidet beim Abschluss eines Vorhabens, ob es ins Archiv wandert. Archiviert wird nur,
 * was wirklich fertig ist: `open` zählt jedes Ticket des Vorhabens, das nicht `done` ist —
 * das Epic eingeschlossen, es schließt sich inzwischen selbst.
 *
 * Bleibt etwas liegen, bleibt das Vorhaben auf dem Board stehen. Ein Vorhaben, das mit
 * liegengebliebenen Tickets endet, würde sonst still offene Arbeit mitnehmen, und niemand
 * käme je darauf zurück. Das wäre schlimmer als ein volles Board.
 */
export function archiveStampOnFinish(openTickets: number): string | null {
  return openTickets === 0 ? nowIso() : null
}

function requireGoal(goalId: number): Goal {
  const goal = getGoal(goalId)
  if (!goal) throw new Error(mainT()('main.error.goalGone'))
  return goal
}
