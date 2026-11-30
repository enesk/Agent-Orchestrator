import type { AgentRole, Ticket } from '@shared/types'

/**
 * Kettentreue bei der Agentenwahl, bewusst ohne Datenbankzugriff: reine Funktionen über ihre
 * Eingabe. Steht ein Ticket zur Arbeit an, dessen Vorbedingungen ein Agent erledigt hat, ist
 * dieser Agent der naheliegende Nächste — seine CLI-Sitzung kennt das Projekt, den Entwurf und
 * die Konventionen bereits, statt sie zum vierten Mal von null zu lesen.
 */

/**
 * Was ein Ticket im Vorhaben ist. Erkannt wird das an der Zuständigkeit, wie die App sie
 * ohnehin führt — nie am Titel: ein Ticket, das einem Agenten mit einer anderen Rolle als
 * `worker` zugewiesen ist (`reviewer`, `pm`, `planner`), ist eine Abnahme bzw. ein Review.
 * `unknown` heißt: die Zuweisung zeigt auf einen Agenten, den es nicht mehr gibt.
 */
export type TicketDuty = 'work' | 'acceptance' | 'unknown'

/** Liefert die Rolle eines Agenten, oder `null`, wenn es ihn nicht mehr gibt. */
export type RoleLookup = (agentId: string) => AgentRole | null

export function ticketDuty(ticket: Ticket, roleOf: RoleLookup): TicketDuty {
  if (!ticket.assignedAgentId) return 'work'
  const role = roleOf(ticket.assignedAgentId)
  if (role === null) return 'unknown'
  return role === 'worker' ? 'work' : 'acceptance'
}

export interface ChainAffinity {
  /**
   * Der Agent, der die inhaltlich nächste Vorbedingung erledigt hat — eine **Bevorzugung**,
   * kein Zwang. `null` heißt: kein Anhaltspunkt, es gilt die gewöhnliche Logik.
   */
  preferredAgentId: string | null
  /** Die Vorbedingung, aus der der Vorzug kommt — für das Protokoll. */
  preferredFromTicketNumber: number | null
  /**
   * Agenten, die die geprüften Tickets gebaut haben. Nur bei einer Abnahme bzw. einem Review
   * gefüllt und dort eine harte Sperre: niemand prüft seine eigene Arbeit.
   */
  excludedAgentIds: readonly string[]
}

export interface ChainAffinityInput {
  ticket: Ticket
  duty: TicketDuty
  /** Die erfassten Vorbedingungen des Tickets. */
  dependencies: readonly Ticket[]
  /** Alle Tickets des Vorhabens — nötig, um Epics auf ihre Teiltickets aufzulösen. */
  worksetTickets: readonly Ticket[]
  /** Die erfassten Vorbedingungen eines beliebigen Tickets — für Epics, die so gruppieren. */
  dependenciesOf: (ticketId: string) => Ticket[]
  roleOf: RoleLookup
}

/**
 * Entscheidet, wen die Kette nahelegt und wen sie ausschließt.
 *
 * - `work`: der Erbauer der inhaltlich nächsten erledigten Vorbedingung wird bevorzugt.
 * - `acceptance`: kein Vorzug, dafür sind die Erbauer der geprüften Tickets gesperrt.
 * - `unknown`: im Zweifel kein Affinitäts-Vorzug und keine Sperre.
 *
 * Gesperrt wird nur, was eine Abnahme als Vorbedingung **erfasst** hat — nur dann steht fest,
 * was sie prüft. Ohne erfasste Vorbedingungen bleibt es beim fehlenden Vorzug: alle Erbauer
 * des Vorhabens zu sperren hieße meist, niemanden übrig zu lassen, und eine Sperre, die aus
 * einer Vermutung kommt, ist keine.
 */
export function chainAffinity(input: ChainAffinityInput): ChainAffinity {
  const { ticket, duty, roleOf } = input
  if (duty === 'unknown') {
    return { preferredAgentId: null, preferredFromTicketNumber: null, excludedAgentIds: [] }
  }

  if (duty === 'acceptance') {
    const checked = expandForAcceptance(
      input.dependencies,
      input.worksetTickets,
      input.dependenciesOf,
    )
    return {
      preferredAgentId: null,
      preferredFromTicketNumber: null,
      excludedAgentIds: buildersOf(checked),
    }
  }

  const finished = input.dependencies.filter(
    (entry) => entry.status === 'done' && entry.assignedAgentId,
  )
  const nearest = pickNearest(ticket, finished)
  const candidate = nearest?.assignedAgentId ?? null
  // Nur ein Umsetzer kommt als Vorzug in Frage — eine Abnahme baut das nächste Ticket nicht.
  const preferred = candidate && roleOf(candidate) === 'worker' ? candidate : null
  return {
    preferredAgentId: preferred,
    preferredFromTicketNumber: preferred ? (nearest?.number ?? null) : null,
    excludedAgentIds: [],
  }
}

/**
 * Die inhaltlich nächste erledigte Vorbedingung: die unmittelbar vorangehende in der
 * Ticketreihenfolge. Gibt es keine vorangehende, ist die zuletzt abgeschlossene ein
 * brauchbarer Ersatz — besser als zu raten.
 */
function pickNearest(ticket: Ticket, finished: readonly Ticket[]): Ticket | null {
  const before = finished.filter((entry) => entry.sortOrder < ticket.sortOrder)
  if (before.length > 0) {
    return [...before].sort((a, b) => b.sortOrder - a.sortOrder || b.number - a.number)[0] ?? null
  }
  return (
    [...finished].sort(
      (a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.number - a.number,
    )[0] ?? null
  )
}

/**
 * Die Tickets, die eine Abnahme tatsächlich prüft. Hängt sie an einem Epic, ist das Epic nur
 * die Überschrift: geprüft wird, was darunter gebaut wurde — seine Teiltickets und seine
 * eigenen Vorbedingungen. Ein Epic hat keine eigene Umsetzung und damit keinen Erbauer.
 */
function expandForAcceptance(
  dependencies: readonly Ticket[],
  worksetTickets: readonly Ticket[],
  dependenciesOf: (ticketId: string) => Ticket[],
): Ticket[] {
  const result = new Map<string, Ticket>()
  for (const dependency of dependencies) {
    result.set(dependency.id, dependency)
    if (dependency.category !== 'epic') continue
    // Ein Epic gruppiert über `epicId` oder über seine eigenen Vorbedingungen — beides zählt.
    for (const entry of worksetTickets) {
      if (entry.epicId === dependency.id) result.set(entry.id, entry)
    }
    for (const entry of dependenciesOf(dependency.id)) {
      if (entry.category !== 'epic') result.set(entry.id, entry)
    }
  }
  return [...result.values()]
}

function buildersOf(checked: readonly Ticket[]): string[] {
  const ids = new Set<string>()
  for (const entry of checked) {
    if (entry.assignedAgentId) ids.add(entry.assignedAgentId)
  }
  return [...ids]
}
