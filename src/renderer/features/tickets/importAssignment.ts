import type { AgentRole, ProjectAgent } from '@shared/types'

/**
 * Die Zuständigkeitswahl des Importdialogs — wer umsetzt, wer abnimmt. Sie ersetzt beim
 * Import jedes `assignee` der Datei, deshalb lohnt es sich, sie je Projekt zu merken:
 * dieselben Ticketsets kommen immer wieder aus derselben Quelle.
 */
export interface ImportAssignmentChoice {
  workerAgentId: string | null
  reviewerAgentId: string | null
}

/**
 * Rollen, die abnehmen dürfen. Dieselbe Grenze zieht `ticketDuty()` zur Laufzeit: alles außer
 * `worker` gilt dort als Abnahme — ein Prüfticket muss also einem solchen Agenten gehören,
 * sonst trennt die Kettentreue Prüfer und Umsetzer nicht.
 */
const REVIEW_ROLES: readonly AgentRole[] = ['reviewer', 'pm', 'planner']

export function isReviewRole(role: AgentRole): boolean {
  return REVIEW_ROLES.includes(role)
}

/** Umsetzung: Rolle `worker` zuerst, sonst darf es jeder Agent des Projekts sein. */
export function workerCandidates(agents: readonly ProjectAgent[]): ProjectAgent[] {
  const workers = agents.filter((agent) => agent.role === 'worker')
  return workers.length > 0 ? workers : [...agents]
}

/** Abnahme: nur Rollen, die `ticketDuty()` auch als Abnahme lesen würde. */
export function reviewerCandidates(agents: readonly ProjectAgent[]): ProjectAgent[] {
  const order = (role: AgentRole): number => REVIEW_ROLES.indexOf(role)
  return agents.filter((agent) => isReviewRole(agent.role)).sort((a, b) => order(a.role) - order(b.role))
}

function storageKey(projectId: string): string {
  return `orchestrator.ticketImport.assignment.${projectId}`
}

function idOf(value: unknown, known: ReadonlySet<string>): string | null {
  return typeof value === 'string' && known.has(value) ? value : null
}

/**
 * Die gemerkte Auswahl, auf die heute vorhandenen Agenten geprüft. Ein Agent, den es nicht
 * mehr gibt, fällt heraus — gemerkt wird eine Erleichterung, keine Zusage.
 */
export function readRememberedChoice(
  projectId: string,
  agents: readonly ProjectAgent[],
): ImportAssignmentChoice | null {
  const known = new Set(agents.map((agent) => agent.id))
  try {
    const raw = window.localStorage.getItem(storageKey(projectId))
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return null
    const record = parsed as Record<string, unknown>
    return {
      workerAgentId: idOf(record.workerAgentId, known),
      reviewerAgentId: idOf(record.reviewerAgentId, known),
    }
  } catch {
    return null
  }
}

export function rememberChoice(projectId: string, choice: ImportAssignmentChoice): void {
  try {
    window.localStorage.setItem(storageKey(projectId), JSON.stringify(choice))
  } catch {
    // Ein voller oder gesperrter Speicher darf den Import nicht aufhalten.
  }
}

/** Vorbelegung aus den Projektagenten: der erste passende je Spalte, sonst unzugewiesen. */
export function defaultChoice(agents: readonly ProjectAgent[]): ImportAssignmentChoice {
  return {
    workerAgentId: workerCandidates(agents)[0]?.id ?? null,
    reviewerAgentId: reviewerCandidates(agents)[0]?.id ?? null,
  }
}
