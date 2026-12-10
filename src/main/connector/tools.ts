import path from 'node:path'
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import {
  CONNECTOR_ALLOWED_EXTENSIONS,
  CONNECTOR_MAX_FILE_BYTES,
} from '@shared/constants'
import {
  TicketImportError,
  detectImportDuty,
  parseTicketImportFile,
  planTicketImport,
  type TicketImportFile,
} from '@shared/ticketImport'
import type { Project, Ticket } from '@shared/types'
import { notify } from '../app/notifications'
import { mainT } from '../app/settings'
import { saveAttachment } from '../chat'
import { listProjectAgents } from '../db/repositories/agents'
import { listProjects } from '../db/repositories/projects'
import {
  getTicketByExternalId,
  getTicketByNumber,
  listTickets,
} from '../db/repositories/tickets'
import { emitEvent } from '../ipc/events'
import { fail, ok } from '../mcp/tools/result'
import { mimeForExtension } from '../remote/mime'
import * as tickets from '../tickets/TicketService'
import { recordCall } from './audit'
import { analyzeSchedule } from './schedule'

/**
 * Die vier Werkzeuge, die claude.ai über den Konnektor sieht. Der Umfang ist die
 * Sicherheitsgrenze dieses Servers und nicht erweiterbar, ohne diesen Satz zu ändern:
 *
 * **Lesen, prüfen, Tickets anlegen, Datei anhängen. Nichts starten, nichts löschen,
 * nichts an Einstellungen, Agenten, Skills oder MCP-Servern ändern.**
 *
 * Grund: Die Agenten dieser App haben über SSH Zugang zu Produktionsservern. Ein aus dem
 * Internet erreichbarer Startknopf wäre ein Fernzugriff auf laufende Webseiten. Ein Vorhaben
 * startet weiterhin ausschließlich Enes in der App.
 */

const ticketSetSchema = z.union([z.string().min(1), z.record(z.string(), z.unknown())])

type TicketSetInput = z.output<typeof ticketSetSchema>

interface ReadSet {
  file: TicketImportFile
  json: string
}

/** Nimmt das Ticketset als JSON-Objekt **oder** als JSON-Text — beides kommt aus Chats vor. */
function readSet(input: TicketSetInput): ReadSet | { error: string } {
  const json = typeof input === 'string' ? input : JSON.stringify(input)
  try {
    return { file: parseTicketImportFile(json), json }
  } catch (error) {
    if (error instanceof TicketImportError) return { error: error.message }
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/** Kennung oder Name, Groß- und Kleinschreibung gleichgültig. Mehrdeutiges wird abgelehnt. */
function resolveProject(raw: string): { project: Project } | { error: string } {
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

interface AgentChoice {
  id: string | null
  label: string
  error?: string
}

function resolveAgent(projectId: string, raw: string | undefined): AgentChoice {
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

function sanitizeFileName(name: string): string {
  // Kein Pfad, kein `..`, nichts Exotisches: nur der Basisname, und der auf harmlose Zeichen
  // reduziert. Derselbe Schnitt wie beim Anhang aus der Oberfläche.
  const base = path.basename(name.replace(/\\/g, '/')).replace(/[^\p{L}\p{N}._-]+/gu, '_')
  const trimmed = base.replace(/^\.+/, '').slice(0, 120)
  return trimmed || 'datei'
}

function epicNumberOf(created: readonly Ticket[]): number | null {
  return created.find((ticket) => ticket.category === 'epic')?.number ?? null
}

export function registerConnectorTools(server: McpServer): void {
  // --- 1. Projekte ---------------------------------------------------------

  server.registerTool(
    'list_projects',
    {
      title: 'Projekte auflisten',
      description:
        'Listet die Projekte des Orchestrators mit Kennung (id) und Name. Rufe das zuerst ' +
        'auf: alle anderen Werkzeuge brauchen ein Projekt, und du darfst es entweder über ' +
        'die Kennung oder über den Namen angeben. Dieser Konnektor kann ausschließlich ' +
        'lesen, Ticketsets importieren und Dateien an Tickets hängen — es lässt sich damit ' +
        'nichts starten, nichts löschen und keine Einstellung ändern.',
      inputSchema: {},
      annotations: { title: 'Projekte auflisten', readOnlyHint: true },
    },
    () => {
      const projects = listProjects()
      recordCall('list_projects', null, 'ok', `${projects.length} Projekte`)
      if (projects.length === 0) return ok('Es gibt noch kein Projekt im Orchestrator.')
      const lines = projects.map((project) => `- ${project.name} — id: ${project.id}`)
      return ok(`${projects.length} Projekte:\n${lines.join('\n')}`)
    },
  )

  // --- 2. Prüfen -----------------------------------------------------------

  server.registerTool(
    'validate_ticket_set',
    {
      title: 'Ticketset prüfen',
      description:
        'Prüft ein Ticketset, ohne etwas zu schreiben. Rufe das IMMER vor ' +
        '`import_ticket_set` auf und behebe zuerst die Befunde. Geprüft wird: ob das Format ' +
        'stimmt (schema_version 1.x, meta/epic/tickets), wie viele Tickets entstehen oder ' +
        'aktualisiert werden, welche Warnungen der Importer hat und welche Tickets als ' +
        'Abnahme erkannt werden. Zusätzlich die Ablaufplanung: die Stufen — welche Tickets ' +
        'gleichzeitig startbar sind und wie tief die längste Kette ist — und die ' +
        'Datei-Kollisionen, also dieselbe Datei in `files` zweier Tickets derselben Stufe. ' +
        'Eine Kollision heißt, dass zwei Agenten gleichzeitig dieselbe Datei ändern würden: ' +
        'Löse sie auf, indem du ein Ticket über `depends_on` hinter das andere legst oder die ' +
        'Dateien anders aufteilst. `ticket_set` ist das Ticketset selbst, als JSON-Objekt ' +
        'oder als JSON-Text.',
      inputSchema: {
        project: z.string().describe('Kennung oder Name des Projekts aus `list_projects`'),
        ticket_set: ticketSetSchema.describe('Das Ticketset — JSON-Objekt oder JSON-Text'),
      },
      annotations: { title: 'Ticketset prüfen', readOnlyHint: true },
    },
    ({ project, ticket_set }) => {
      const found = resolveProject(project)
      if ('error' in found) {
        recordCall('validate_ticket_set', project, 'abgelehnt', found.error)
        return fail(found.error)
      }

      const read = readSet(ticket_set)
      if ('error' in read) {
        recordCall('validate_ticket_set', found.project.name, 'abgelehnt', read.error)
        return fail(`Ungültig: ${read.error}`)
      }

      const existing = listTickets({ projectId: found.project.id })
      const existingExternalIds = existing
        .map((ticket) => ticket.externalId)
        .filter((id): id is string => id !== null)
      const plan = planTicketImport(read.file, { existingExternalIds })
      const schedule = analyzeSchedule(read.file)

      const acceptance = read.file.tickets.filter((entry) => detectImportDuty(entry) === 'acceptance')
      const lines: string[] = []

      lines.push(`Projekt: ${found.project.name} (${found.project.id})`)
      lines.push(`Format: gültig (schema_version ${plan.meta.schemaVersion})`)
      lines.push(
        `Tickets: ${plan.tickets.length} geplant — ` +
          `${plan.tickets.filter((ticket) => ticket.isNew).length} neu, ` +
          `${plan.tickets.filter((ticket) => !ticket.isNew).length} Aktualisierung` +
          (read.file.epic ? `; Epic „${read.file.epic.title}" ist dabei` : '; kein Epic im Set'),
      )

      lines.push(
        acceptance.length === 0
          ? 'Abnahmetickets: keine erkannt — alle Tickets gelten als Umsetzung.'
          : `Abnahmetickets (${acceptance.length}): ` +
              acceptance.map((entry) => `${entry.id} „${entry.title}"`).join('; '),
      )

      lines.push(
        plan.guidelines
          ? `Vorgaben-Dokument: „${plan.guidelines.title}" aus ${plan.guidelines.sectionKeys.length} ` +
            `meta-${plan.guidelines.sectionKeys.length === 1 ? 'Abschnitt' : 'Abschnitten'}`
          : 'Vorgaben-Dokument: keines (meta enthält nur die bekannten Schlüssel)',
      )

      lines.push(
        plan.warnings.length === 0
          ? 'Warnungen des Importers: keine'
          : `Warnungen des Importers (${plan.warnings.length}):\n` +
              plan.warnings.map((warning) => `  - ${warning}`).join('\n'),
      )

      if (plan.unrepresented.length > 0) {
        lines.push(`Nicht abbildbar: ${plan.unrepresented.join(', ')}`)
      }
      if (plan.carriedTicketFields.length > 0) {
        lines.push(
          `Zusätzlich mitgeführte Ticketfelder: ${plan.carriedTicketFields.join(', ')} ` +
            '(landen in der Beschreibung unter „Weitere Angaben")',
        )
      }

      lines.push('')
      lines.push(
        `Stufen: ${schedule.depth} (tiefste Kette), gleichzeitig startbar höchstens ` +
          `${schedule.widest} ${schedule.widest === 1 ? 'Ticket' : 'Tickets'}`,
      )
      for (const stage of schedule.stages) {
        lines.push(`  Stufe ${stage.stage}: ${stage.externalIds.join(', ')}`)
      }
      if (schedule.cyclic.length > 0) {
        lines.push(
          `ACHTUNG — Abhängigkeitszyklus: ${schedule.cyclic.join(', ')} können nie starten. ` +
            'Brich den Kreis auf, bevor du importierst.',
        )
      }

      if (schedule.collisions.length === 0) {
        lines.push('Datei-Kollisionen: keine — kein Ticket einer Stufe teilt eine Datei mit einem anderen.')
      } else {
        lines.push(`ACHTUNG — Datei-Kollisionen (${schedule.collisions.length}):`)
        for (const collision of schedule.collisions) {
          lines.push(
            `  Stufe ${collision.stage}: „${collision.file}" in ${collision.externalIds.join(' und ')}`,
          )
        }
        lines.push(
          'Diese Tickets wären gleichzeitig startbar und würden dieselbe Datei ändern. ' +
            'Lege eines über `depends_on` hinter das andere oder teile die Dateien anders auf, ' +
            'und prüfe danach erneut.',
        )
      }

      const blocking = schedule.collisions.length > 0 || schedule.cyclic.length > 0
      lines.push('')
      lines.push(
        blocking
          ? 'Ergebnis: importierbar, aber erst nach dem Beheben der oben genannten Punkte.'
          : 'Ergebnis: in Ordnung — `import_ticket_set` kann laufen.',
      )

      recordCall(
        'validate_ticket_set',
        found.project.name,
        'ok',
        `${plan.tickets.length} Tickets, ${schedule.collisions.length} Kollisionen`,
      )
      return ok(lines.join('\n'))
    },
  )

  // --- 3. Importieren ------------------------------------------------------

  server.registerTool(
    'import_ticket_set',
    {
      title: 'Ticketset importieren',
      description:
        'Importiert ein Ticketset in ein Projekt: Epic, Tickets, Abhängigkeiten und das ' +
        'Vorgaben-Dokument aus `meta`. Es werden nur Tickets angelegt — gestartet wird ' +
        'NICHTS. Die Arbeit beginnt erst, wenn Enes in der App selbst ein Vorhaben startet. ' +
        'Prüfe vorher mit `validate_ticket_set`. `worker_agent` und `reviewer_agent` sind ' +
        'Erwähnungskürzel oder Namen von Agenten des Projekts: der erste bekommt alle ' +
        'Umsetzungstickets, der zweite alle Abnahmetickets. Fehlt eine Angabe, kommen die ' +
        'betroffenen Tickets unzugewiesen an — Enes kann die Zuständigkeit in der App ' +
        'nachtragen. Ein zweiter Import mit denselben Kennungen aktualisiert die vorhandenen ' +
        'Tickets statt sie zu verdoppeln; ihren Status behalten sie. Zurück kommen die ' +
        'Ticketnummern und die Nummer des Epics — die brauchst du für `attach_file`.',
      inputSchema: {
        project: z.string().describe('Kennung oder Name des Projekts aus `list_projects`'),
        ticket_set: ticketSetSchema.describe('Das Ticketset — JSON-Objekt oder JSON-Text'),
        worker_agent: z
          .string()
          .optional()
          .describe('Agent für alle Umsetzungstickets; fehlt er, bleiben sie unzugewiesen'),
        reviewer_agent: z
          .string()
          .optional()
          .describe('Agent für alle Abnahmetickets; fehlt er, bleiben sie unzugewiesen'),
      },
      annotations: { title: 'Ticketset importieren', readOnlyHint: false, destructiveHint: false },
    },
    ({ project, ticket_set, worker_agent, reviewer_agent }) => {
      const found = resolveProject(project)
      if ('error' in found) {
        recordCall('import_ticket_set', project, 'abgelehnt', found.error)
        return fail(found.error)
      }

      const read = readSet(ticket_set)
      if ('error' in read) {
        recordCall('import_ticket_set', found.project.name, 'abgelehnt', read.error)
        return fail(`Nicht importiert — ungültig: ${read.error}`)
      }

      const worker = resolveAgent(found.project.id, worker_agent)
      if (worker.error) {
        recordCall('import_ticket_set', found.project.name, 'abgelehnt', worker.error)
        return fail(worker.error)
      }
      const reviewer = resolveAgent(found.project.id, reviewer_agent)
      if (reviewer.error) {
        recordCall('import_ticket_set', found.project.name, 'abgelehnt', reviewer.error)
        return fail(reviewer.error)
      }

      // Derselbe Weg wie der Importdialog in der App: die Auswahl ersetzt jedes `assignee`
      // der Datei, auch dann, wenn beide Angaben fehlen und alles unzugewiesen bleibt.
      const result = tickets.importJson(found.project.id, read.json, {
        workerAgentId: worker.id,
        reviewerAgentId: reviewer.id,
      })

      const epicNumber = epicNumberOf(result.tickets)
      const numbers = result.tickets
        .filter((ticket) => ticket.category !== 'epic')
        .map((ticket) => ticket.number)
        .sort((a, b) => a - b)

      const setTitle =
        read.file.epic?.title.trim() ||
        read.file.meta.feature_key?.trim() ||
        read.file.meta.project?.trim() ||
        'Ticketset'

      notifyImport(setTitle, result.tickets.length, worker.id === null && reviewer.id === null)

      const lines: string[] = []
      lines.push(
        `Importiert in „${found.project.name}": ${result.created} neu, ${result.updated} aktualisiert.`,
      )
      lines.push(
        epicNumber === null
          ? 'Epic: keines im Set — Anhänge gehören dann an ein einzelnes Ticket.'
          : `Epic: #${epicNumber} — hänge Entwürfe mit \`attach_file\` hier an, dann erben alle Teiltickets sie.`,
      )
      lines.push(numbers.length > 0 ? `Tickets: ${numbers.map((number) => `#${number}`).join(', ')}` : 'Tickets: keine')
      lines.push(`Umsetzung: ${worker.label} · Abnahme: ${reviewer.label}`)
      if (result.guidelines) {
        lines.push(
          `Vorgaben-Dokument „${result.guidelines.title}" ${result.guidelines.created ? 'angelegt' : 'fortgeschrieben'}.`,
        )
      }
      if (result.warnings.length > 0) {
        lines.push(`Warnungen:\n${result.warnings.map((warning) => `  - ${warning}`).join('\n')}`)
      }
      lines.push(
        'Es läuft noch nichts: Das Vorhaben startet Enes in der App — dieser Konnektor kann ' +
          'das nicht und soll es nicht.',
      )

      recordCall(
        'import_ticket_set',
        found.project.name,
        'ok',
        `${result.created} neu, ${result.updated} aktualisiert`,
      )
      return ok(lines.join('\n'))
    },
  )

  // --- 4. Datei anhängen ---------------------------------------------------

  server.registerTool(
    'attach_file',
    {
      title: 'Datei an ein Ticket hängen',
      description:
        'Hängt eine Datei an ein Ticket — gedacht ist das Epic: Was am Epic hängt, erben ' +
        'alle Teiltickets des Vorhabens, die Agenten bekommen es also vorgelegt. Genau so ' +
        'kommt ein HTML-Mockup aus diesem Chat in die Umsetzung. `ticket` ist die ' +
        'Ticketnummer (z. B. 42, wie `import_ticket_set` sie zurückgibt) oder die Kennung ' +
        'aus der Importdatei (z. B. „EPIC-1"). `encoding` ist „text" für HTML, CSS, ' +
        'Markdown, JSON, SVG und Text und „base64" für Bilder und PDF. Erlaubt sind nur die ' +
        'Endungen html, htm, css, md, json, txt, svg, png, jpg, jpeg, webp und pdf, höchstens ' +
        '5 MB je Datei. Der Dateiname wird bereinigt: kein Pfad, kein `..`.',
      inputSchema: {
        project: z.string().describe('Kennung oder Name des Projekts aus `list_projects`'),
        ticket: z
          .union([z.number().int().positive(), z.string().min(1)])
          .describe('Ticketnummer (42) oder Kennung aus der Importdatei („EPIC-1")'),
        filename: z.string().min(1).describe('Dateiname mit Endung, z. B. „mockup.html"'),
        content: z.string().describe('Der Inhalt — Text oder Base64, je nach `encoding`'),
        encoding: z
          .enum(['text', 'base64'])
          .default('text')
          .describe('„text" für HTML/CSS/MD/JSON/SVG/TXT, „base64" für PNG/JPG/WEBP/PDF'),
      },
      annotations: { title: 'Datei anhängen', readOnlyHint: false, destructiveHint: false },
    },
    async ({ project, ticket, filename, content, encoding }) => {
      const found = resolveProject(project)
      if ('error' in found) {
        recordCall('attach_file', project, 'abgelehnt', found.error)
        return fail(found.error)
      }

      const target = resolveTicket(found.project.id, ticket)
      if ('error' in target) {
        recordCall('attach_file', found.project.name, 'abgelehnt', target.error)
        return fail(target.error)
      }

      const safeName = sanitizeFileName(filename)
      const extension = path.extname(safeName).toLowerCase()
      if (!CONNECTOR_ALLOWED_EXTENSIONS.includes(extension)) {
        const message =
          `Die Endung „${extension || '(keine)'}" ist nicht erlaubt. Möglich sind: ` +
          `${CONNECTOR_ALLOWED_EXTENSIONS.join(', ')}.`
        recordCall('attach_file', found.project.name, 'abgelehnt', message)
        return fail(message)
      }

      const decoded = decodeContent(content, encoding)
      if ('error' in decoded) {
        recordCall('attach_file', found.project.name, 'abgelehnt', decoded.error)
        return fail(decoded.error)
      }
      if (decoded.data.byteLength > CONNECTOR_MAX_FILE_BYTES) {
        // Byte-genau: bei knappem Überschreiten wären zwei gerundete Werte gleich, und die
        // Meldung läse sich als „5 MB ist größer als 5 MB".
        const message =
          `Die Datei ist ${decoded.data.byteLength} Byte groß — erlaubt sind ` +
          `${CONNECTOR_MAX_FILE_BYTES} Byte (${formatBytes(CONNECTOR_MAX_FILE_BYTES)}).`
        recordCall('attach_file', found.project.name, 'abgelehnt', message)
        return fail(message)
      }

      const attachment = await saveAttachment({
        fileName: safeName,
        mimeType: mimeForExtension(extension),
        dataBase64: decoded.data.toString('base64'),
        ticketId: target.ticket.id,
      })

      // Ohne dieses Ereignis sieht ein offenes Fenster die Datei erst nach dem nächsten Laden.
      emitEvent('ticket.changed', {
        projectId: found.project.id,
        ticketId: target.ticket.id,
        action: 'updated',
      })

      recordCall(
        'attach_file',
        found.project.name,
        'ok',
        `${safeName} an #${target.ticket.number} (${formatBytes(attachment.size)})`,
      )
      return ok(
        `„${safeName}" (${formatBytes(attachment.size)}) hängt an #${target.ticket.number} ` +
          `„${target.ticket.title}".` +
          (target.ticket.category === 'epic'
            ? ' Weil es das Epic ist, erben alle Teiltickets des Vorhabens die Datei.'
            : ' Hinweis: Nur das Epic vererbt seine Dateien an die Teiltickets.'),
      )
    },
  )
}

function resolveTicket(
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

function decodeContent(
  content: string,
  encoding: 'text' | 'base64',
): { data: Buffer } | { error: string } {
  if (encoding === 'text') return { data: Buffer.from(content, 'utf8') }

  const cleaned = content.replace(/\s+/g, '')
  if (cleaned === '' || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    return {
      error:
        'Der Inhalt ist kein gültiges Base64. Schicke Text mit `encoding: "text"` und nur ' +
        'Bilder oder PDF als Base64 — ohne `data:`-Präfix.',
    }
  }
  return { data: Buffer.from(cleaned, 'base64') }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Ein Import von außen ist ein Ereignis, von dem Enes erfahren soll — auch dann, wenn er
 * gerade im Fenster steht: Tickets, die niemand angelegt hat, wären sonst eine Überraschung.
 */
function notifyImport(title: string, count: number, unassigned: boolean): void {
  const t = mainT()
  notify({
    title: t('main.notify.connectorImport'),
    body:
      t('main.notify.connectorImportBody', { title, count }) +
      (unassigned ? ` ${t('main.notify.connectorImportUnassigned')}` : ''),
    whenFocused: true,
  })
}
