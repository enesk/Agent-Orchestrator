import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { CONNECTOR_MAX_PENDING_START_REQUESTS } from '@shared/constants'
import type { AgentQuestion, GoalStartApprovalAction, Project, Ticket } from '@shared/types'
import { listTickets } from '../db/repositories/tickets'
import { fail, ok } from '../mcp/tools/result'
// Bewusst **nur** diese zwei: `requestStart` legt eine wartende Anfrage an, `getRequest`
// liest sie. Eine Entscheidung trifft `decide`, und das wird hier nicht importiert — siehe
// den Absatz unten.
import { ApprovalLimitError, getRequest, requestStart } from '../questions'
import { recordCall } from './audit'
import { resolveAgent, resolveProject, resolveTicket } from './resolve'

/**
 * Die beiden Werkzeuge, mit denen claude.ai ein Vorhaben **anfragen** kann — und nur
 * anfragen. `request_goal_start` legt eine ausstehende Startanfrage an, `get_start_request`
 * liest ihren Zustand. Gestartet wird dabei nichts.
 *
 * **Warum der Konnektor selbst nie freigeben kann**, in drei voneinander unabhängigen
 * Schichten:
 *
 *  1. Dieses Modul importiert aus `../questions` ausschließlich `requestStart`, `getRequest`
 *     und `ApprovalLimitError`. `decide` — die einzige Funktion, die eine Aktion ausführt —
 *     wird hier nicht importiert und steht keinem Werkzeug dieses Servers zur Verfügung.
 *  2. Der Konnektor-Server hat überhaupt keinen Zugang zu IPC: er ist ein eigener
 *     HTTP-Server auf einem eigenen Port, der nur `registerConnectorTools` bedient. Der
 *     Kanal `questions.decide` existiert für ihn nicht.
 *  3. Entscheiden kann nur, wer am Fenster sitzt oder über die Fernzugriff-Brücke kommt —
 *     und die liegt hinter Cloudflare Access, nicht hinter dem Geheimnis im Pfad.
 *
 * Der Grund für diesen Aufwand: Die Agenten laufen mit `--dangerously-skip-permissions` und
 * haben über SSH Zugang zu Produktionsservern. Ein Start ohne Freigabe würde aus dem
 * geheimen Link eine Fernsteuerung von Enes' Live-Seiten machen.
 */

const ticketReferenceSchema = z.union([z.number().int().positive(), z.string().min(1)])

/**
 * Der Wortlaut der Beschreibung ist Teil der Absicherung: Claude darf dem Nutzer auf keinen
 * Fall „gestartet" melden, wenn in Wahrheit nur eine Anfrage wartet. Deshalb steht es hier
 * dreimal und in der Rückgabe ein viertes Mal.
 */
const REQUEST_DESCRIPTION = `Fragt an, ob ein Vorhaben über vorhandene Tickets gestartet werden \
soll. **Dieses Werkzeug startet NICHTS.** Es legt eine ausstehende Startanfrage an; in der App \
erscheint daraufhin eine Freigabe, und erst wenn Enes dort „Erlauben" wählt, beginnt die \
Arbeit. Lehnt er ab oder entscheidet er 24 Stunden lang nicht, verfällt die Anfrage und es \
passiert nichts.

Melde dem Nutzer deshalb niemals, das Vorhaben sei gestartet, laufe oder sei in Arbeit. Richtig \
ist: „Die Startanfrage liegt in deiner App und wartet auf deine Freigabe." Ob sie freigegeben \
wurde, erfährst du ausschließlich über \`get_start_request\` — rate es nicht und nimm es nicht an.

Gib entweder \`epic\` an (Nummer oder Kennung des Epics; dann gehören alle Teiltickets des Epics \
dazu) oder \`tickets\` (Liste von Ticketnummern oder Kennungen) — eines von beiden, nicht beides. \
Die Tickets müssen vorher da sein, etwa über \`import_ticket_set\`. \`worker_agent\` und \
\`reviewer_agent\` sind Erwähnungskürzel oder Namen von Agenten des Projekts und bestimmen, wer \
umsetzen und wer abnehmen darf; fehlen sie, gelten alle Agenten des Projekts, genau wie bei \
einem Start ohne Auswahl in der App. Zurück kommt die Kennung der Anfrage.

Es dürfen höchstens ${CONNECTOR_MAX_PENDING_START_REQUESTS} Anfragen gleichzeitig warten. Stelle \
pro Vorhaben genau eine und frage nicht erneut, solange eine offen ist.`

interface ResolvedSet {
  tickets: Ticket[]
  title: string
  epicNumber: number | null
}

/** Das Epic und seine Teiltickets — dasselbe, was in der App alle Tickets des Epics wären. */
function fromEpic(project: Project, reference: number | string): ResolvedSet | { error: string } {
  const found = resolveTicket(project.id, reference)
  if ('error' in found) return found
  if (found.ticket.category !== 'epic') {
    return {
      error:
        `#${found.ticket.number} „${found.ticket.title}" ist kein Epic. Gib ein Epic an, oder ` +
        'nimm `tickets` mit einer Liste von Ticketnummern.',
    }
  }

  const children = listTickets({ projectId: project.id }).filter(
    (ticket) => ticket.epicId === found.ticket.id && ticket.category !== 'epic',
  )
  if (children.length === 0) {
    return {
      error:
        `Das Epic #${found.ticket.number} „${found.ticket.title}" hat keine Teiltickets. ` +
        'Importiere das Ticketset zuerst.',
    }
  }

  return { tickets: children, title: found.ticket.title, epicNumber: found.ticket.number }
}

/** Einzelne Tickets, wie sie der Nutzer in der App von Hand auswählen würde. */
function fromTickets(
  project: Project,
  references: readonly (number | string)[],
): ResolvedSet | { error: string } {
  const chosen: Ticket[] = []
  for (const reference of references) {
    const found = resolveTicket(project.id, reference)
    if ('error' in found) return found
    if (found.ticket.category === 'epic') {
      return {
        error:
          `#${found.ticket.number} „${found.ticket.title}" ist ein Epic. Gib es über \`epic\` ` +
          'an — dann gehören seine Teiltickets dazu — oder nenne die Teiltickets einzeln.',
      }
    }
    if (!chosen.some((ticket) => ticket.id === found.ticket.id)) chosen.push(found.ticket)
  }

  if (chosen.length === 0) return { error: 'Gib mindestens ein Ticket an.' }
  return {
    tickets: chosen,
    title: chosen.length === 1 ? chosen[0]!.title : `${chosen.length} ausgewählte Tickets`,
    epicNumber: null,
  }
}

/**
 * Was in der Freigabe steht. Enes soll ohne Rückfrage erkennen können, was er erlaubt:
 * Projekt, Titel, Anzahl Tickets, welche Agenten, woher die Anfrage kommt und wann.
 */
function describe(project: Project, set: ResolvedSet, agentLabels: readonly string[]): string {
  const open = set.tickets.filter((ticket) => ticket.status !== 'done')
  const lines = [
    `Projekt: ${project.name}`,
    set.epicNumber === null
      ? `Vorhaben: „${set.title}"`
      : `Epic: #${set.epicNumber} „${set.title}"`,
    `Tickets: ${set.tickets.length} (davon ${open.length} offen)`,
    `Agenten: ${agentLabels.length === 0 ? 'keine Auswahl — alle Agenten des Projekts' : agentLabels.join(' · ')}`,
    'Herkunft: claude.ai-Konnektor',
    `Zeitpunkt: ${new Date().toLocaleString('de-DE')}`,
  ]
  lines.push('')
  lines.push(
    set.tickets
      .slice(0, 12)
      .map((ticket) => `#${ticket.number} ${ticket.title}`)
      .join('\n') + (set.tickets.length > 12 ? `\n… und ${set.tickets.length - 12} weitere` : ''),
  )
  return lines.join('\n')
}

function stateOf(request: AgentQuestion): string {
  switch (request.status) {
    case 'open':
      return 'wartet auf Enes’ Freigabe — es läuft nichts'
    case 'answered': {
      const goalId = request.actionResult?.goalId
      if (goalId !== undefined) return `freigegeben und gestartet — Vorhaben ${goalId}`
      const error = request.actionResult?.error
      return error === undefined
        ? 'freigegeben — der Start wird gerade ausgeführt'
        : `freigegeben, aber der Start ist fehlgeschlagen: ${error}`
    }
    case 'discarded':
      return 'abgelehnt — es wurde nichts gestartet'
    case 'expired':
      return 'abgelaufen — nicht entschieden, es wurde nichts gestartet'
  }
}

export function registerStartRequestTools(server: McpServer): void {
  // --- 5. Start anfragen ---------------------------------------------------

  server.registerTool(
    'request_goal_start',
    {
      title: 'Start eines Vorhabens anfragen',
      description: REQUEST_DESCRIPTION,
      inputSchema: {
        project: z.string().describe('Kennung oder Name des Projekts aus `list_projects`'),
        epic: ticketReferenceSchema
          .optional()
          .describe('Nummer oder Kennung des Epics; alle Teiltickets gehören dann dazu'),
        tickets: z
          .array(ticketReferenceSchema)
          .optional()
          .describe('Statt `epic`: Ticketnummern oder Kennungen einzeln'),
        worker_agent: z
          .string()
          .optional()
          .describe('Agent, der umsetzen darf; fehlt er, gelten alle Agenten des Projekts'),
        reviewer_agent: z
          .string()
          .optional()
          .describe('Agent, der abnehmen darf; fehlt er, gelten alle Agenten des Projekts'),
      },
      annotations: {
        title: 'Start anfragen',
        readOnlyHint: false,
        destructiveHint: false,
        // Zweimal dieselbe Anfrage stellen heißt zwei wartende Freigaben, nicht zwei Starts.
        idempotentHint: false,
      },
    },
    ({ project, epic, tickets, worker_agent, reviewer_agent }) => {
      const found = resolveProject(project)
      if ('error' in found) {
        recordCall('request_goal_start', project, 'abgelehnt', found.error)
        return fail(found.error)
      }
      const name = found.project.name

      if (epic !== undefined && tickets !== undefined) {
        const message =
          'Gib entweder `epic` oder `tickets` an, nicht beides — sonst ist nicht eindeutig, ' +
          'welche Tickets zum Vorhaben gehören.'
        recordCall('request_goal_start', name, 'abgelehnt', message)
        return fail(message)
      }
      if (epic === undefined && (tickets === undefined || tickets.length === 0)) {
        const message = 'Gib `epic` (Nummer oder Kennung) oder `tickets` (Liste) an.'
        recordCall('request_goal_start', name, 'abgelehnt', message)
        return fail(message)
      }

      const set =
        epic !== undefined ? fromEpic(found.project, epic) : fromTickets(found.project, tickets!)
      if ('error' in set) {
        recordCall('request_goal_start', name, 'abgelehnt', set.error)
        return fail(set.error)
      }

      const worker = resolveAgent(found.project.id, worker_agent)
      if (worker.error) {
        recordCall('request_goal_start', name, 'abgelehnt', worker.error)
        return fail(worker.error)
      }
      const reviewer = resolveAgent(found.project.id, reviewer_agent)
      if (reviewer.error) {
        recordCall('request_goal_start', name, 'abgelehnt', reviewer.error)
        return fail(reviewer.error)
      }

      // Dieselbe Auswahl, die der „Neues Vorhaben"-Dialog mitgibt: eine leere Liste heißt
      // „keine Einschränkung", nicht „kein Agent".
      const selectedAgentIds = [worker.id, reviewer.id].filter((id): id is string => id !== null)
      const agentLabels = [
        ...(worker.id === null ? [] : [`Umsetzung: ${worker.label}`]),
        ...(reviewer.id === null ? [] : [`Abnahme: ${reviewer.label}`]),
      ]

      const action: GoalStartApprovalAction = {
        type: 'goal.startFromTickets',
        origin: 'connector',
        projectId: found.project.id,
        title: set.title,
        ticketIds: set.tickets.map((ticket) => ticket.id),
        epicNumber: set.epicNumber,
        selectedAgentIds,
        agentLabels,
      }

      let request: AgentQuestion
      try {
        request = requestStart({
          action,
          question:
            `Soll das Vorhaben „${set.title}" mit ${set.tickets.length} ` +
            `${set.tickets.length === 1 ? 'Ticket' : 'Tickets'} starten? Angefragt über den ` +
            'claude.ai-Konnektor. Es läuft nichts, bis du erlaubst.',
          context: describe(found.project, set, agentLabels),
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        recordCall(
          'request_goal_start',
          name,
          'abgelehnt',
          error instanceof ApprovalLimitError ? `Grenze erreicht: ${message}` : message,
        )
        return fail(message)
      }

      recordCall(
        'request_goal_start',
        name,
        'ok',
        `Anfrage ${request.id} wartet — „${set.title}", ${set.tickets.length} Tickets`,
      )
      return ok(
        [
          `Startanfrage angelegt: ${request.id}`,
          `Projekt „${name}", Vorhaben „${set.title}", ${set.tickets.length} Tickets.`,
          agentLabels.length === 0
            ? 'Agenten: keine Auswahl — es gelten alle Agenten des Projekts.'
            : `Agenten: ${agentLabels.join(' · ')}.`,
          '',
          'ES LÄUFT NICHTS. Die Freigabe liegt jetzt in Enes’ App und wartet auf seine ' +
            'Entscheidung. Erst sein „Erlauben" startet das Vorhaben; „Ablehnen" oder 24 ' +
            'Stunden ohne Entscheidung lassen es endgültig unangetastet.',
          `Sage dem Nutzer genau das — nicht, dass es gestartet sei. Mit \`get_start_request\` ` +
            `und der Kennung ${request.id} kannst du später nachsehen, wie er entschieden hat.`,
        ].join('\n'),
      )
    },
  )

  // --- 6. Anfrage nachsehen ------------------------------------------------

  server.registerTool(
    'get_start_request',
    {
      title: 'Startanfrage nachsehen',
      description:
        'Zeigt, was aus einer Startanfrage von `request_goal_start` geworden ist: ob sie noch ' +
        'auf Enes’ Freigabe wartet, ob er sie freigegeben hat (dann mit der Kennung des ' +
        'gestarteten Vorhabens), ob er abgelehnt hat oder ob sie nach 24 Stunden ohne ' +
        'Entscheidung abgelaufen ist. Nur dieses Werkzeug sagt dir, ob etwas läuft — nimm es ' +
        'nie an, und frage nicht in kurzen Abständen nachgezählt nach: ob und wann Enes ' +
        'entscheidet, steht allein bei ihm. Dieses Werkzeug kann selbst nichts freigeben und ' +
        'nichts starten; eine Freigabe geht ausschließlich über die App.',
      inputSchema: {
        request_id: z.string().min(1).describe('Die Kennung aus `request_goal_start`'),
      },
      annotations: { title: 'Startanfrage nachsehen', readOnlyHint: true },
    },
    ({ request_id }) => {
      const request = getRequest(request_id)
      if (!request) {
        const message =
          `Es gibt keine Startanfrage „${request_id}". Prüfe die Kennung aus ` +
          '`request_goal_start`.'
        recordCall('get_start_request', null, 'abgelehnt', message)
        return fail(message)
      }

      const action = request.action
      const lines = [
        `Startanfrage ${request.id}: ${stateOf(request)}.`,
        action === null
          ? ''
          : `Vorhaben „${action.title}", ${action.ticketIds.length} Tickets.` +
            (action.agentLabels.length === 0 ? '' : ` ${action.agentLabels.join(' · ')}.`),
        `Angefragt: ${request.askedAt}` +
          (request.answeredAt === null ? '' : ` · entschieden: ${request.answeredAt}`),
      ].filter((line) => line !== '')

      if (request.status === 'open') {
        lines.push(
          'Melde dem Nutzer, dass seine Freigabe noch aussteht — nicht, dass etwas läuft.',
        )
      }

      recordCall('get_start_request', null, 'ok', `${request.id}: ${request.status}`)
      return ok(lines.join('\n'))
    },
  )
}
