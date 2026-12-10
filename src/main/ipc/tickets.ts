import * as tickets from '../tickets/TicketService'
import type { DomainHandlers } from './registry'

export const ticketsHandlers: DomainHandlers<'tickets'> = {
  /**
   * Die Sicht der Oberfläche: Tickets archivierter Vorhaben sind weggeräumt. Der Filter
   * sitzt hier und nicht im Service, damit die Engine und die MCP-Werkzeuge, die dieselbe
   * Funktion aufrufen, weiterhin alles sehen.
   */
  list: (filter) => tickets.list({ ...filter, excludeArchivedGoals: true }),
  get: ({ id }) => tickets.get(id),
  create: (input) => tickets.create(input),
  update: ({ id, patch }) => tickets.update(id, patch),
  remove: async ({ id }) => {
    await tickets.remove(id)
    return { ok: true }
  },
  removeMany: ({ ids }) => tickets.removeMany(ids),
  addComment: ({ ticketId, content, authorType, agentId }) =>
    tickets.addComment({ ticketId, content, authorType, agentId }),
  removeComment: ({ commentId }) => tickets.removeComment(commentId),
  clearComments: ({ ticketId }) => tickets.clearComments(ticketId),
  removeAttachment: async ({ ticketId, attachmentId }) => {
    await tickets.removeAttachment(ticketId, attachmentId)
    return { ok: true }
  },
  setDependencies: ({ ticketId, dependsOn }) => tickets.setDependencies(ticketId, dependsOn),
  importJson: ({ projectId, json, assignment }) =>
    tickets.importJson(projectId, json, assignment),
}
