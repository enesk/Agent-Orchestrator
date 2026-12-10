import {
  CONNECTOR_MAX_PENDING_START_REQUESTS,
  START_REQUEST_TTL_MS,
} from '@shared/constants'
import type { AgentQuestion, ApprovalDecision, GoalStartApprovalAction } from '@shared/types'
import { notifyApproval } from '../app/notifications'
import { mainT } from '../app/settings'
import {
  closeQuestion,
  countOpenApprovals,
  createQuestion,
  getQuestion,
  setActionResult,
} from '../db/repositories/questions'
import { describeError, scopedLogger } from '../Logger'
import { publishQuestion } from './publish'

/**
 * Freigaben: etwas von außen Angefragtes, das **erst** geschieht, wenn Enes „Erlauben"
 * wählt. Bisher gibt es genau einen Fall — eine Startanfrage aus dem claude.ai-Konnektor.
 *
 * Warum es diesen Umweg überhaupt gibt: Die Agenten dieser App laufen mit
 * `--dangerously-skip-permissions` und haben über SSH Zugang zu Produktionsservern. Ein
 * Vorhaben, das aus dem Internet heraus von selbst anläuft, wäre damit eine Fernsteuerung
 * laufender Webseiten — der geheime Link allein darf genau deshalb nie etwas starten. Er
 * darf **fragen**, nichts weiter.
 *
 * Die Freigabe liegt in der Tabelle der Rückfragen (A3) und erscheint dort, wo Enes
 * Rückfragen schon beantwortet; Benachrichtigung und Push laufen über dieselben Wege.
 * Unterschiedlich ist nur, was die Antwort auslöst: eine Rückfrage setzt einen Lauf fort,
 * eine Freigabe führt eine Aktion aus.
 *
 * **Dieses Modul ist die einzige Stelle, die entscheidet.** Der Konnektor importiert aus ihm
 * ausschließlich {@link requestStart} und {@link getRequest} — beide können nichts
 * freigeben. `decide` erreicht nur, wer über die Oberfläche kommt (IPC) oder über die
 * Fernzugriff-Brücke, und die liegt hinter Cloudflare Access.
 */
const log = scopedLogger('approvals')

// ---------------------------------------------------------------------------
// Ausführung — von außen eingehängt
// ---------------------------------------------------------------------------

/**
 * Wie eine freigegebene Aktion ausgeführt wird. Der Dienst kennt die Vorhaben nicht selbst:
 * eingehängt wird in `questions/wiring.ts` auf **denselben** Weg, den die Oberfläche
 * benutzt. Ohne diesen Haken gäbe es einen Importkreis zwischen Vorhaben, Rückfragen und
 * Werkzeugserver — und, schlimmer, die Versuchung einer zweiten Startlogik.
 */
export type ApprovalExecutor = (action: GoalStartApprovalAction) => { goalId: number }

let execute: ApprovalExecutor | null = null

export function registerApprovalExecutor(executor: ApprovalExecutor | null): void {
  execute = executor
}

// ---------------------------------------------------------------------------
// Anfragen
// ---------------------------------------------------------------------------

export interface RequestStartInput {
  action: GoalStartApprovalAction
  /** Die Frage, wie sie in der Oberfläche steht. */
  question: string
  /** Projekt, Titel, Anzahl Tickets, Agenten, Herkunft, Zeitpunkt — alles zum Mitlesen. */
  context: string
}

export class ApprovalLimitError extends Error {
  constructor(readonly pending: number) {
    super(
      `Es warten schon ${pending} Startanfragen auf Enes' Freigabe — mehr als ` +
        `${CONNECTOR_MAX_PENDING_START_REQUESTS} gleichzeitig nimmt der Orchestrator nicht an. ` +
        'Warte, bis er die offenen entschieden hat, und frage dann erneut.',
    )
    this.name = 'ApprovalLimitError'
  }
}

/**
 * Legt eine **ausstehende** Startanfrage an und startet nichts. Der Rückgabewert ist die
 * Zeile, aus der die Freigabe in der Oberfläche entsteht.
 */
export function requestStart(input: RequestStartInput): AgentQuestion {
  const pending = countOpenApprovals()
  if (pending >= CONNECTOR_MAX_PENDING_START_REQUESTS) {
    log.warn('Startanfrage abgelehnt — zu viele warten schon', { pending })
    throw new ApprovalLimitError(pending)
  }

  const request = createQuestion({
    projectId: input.action.projectId,
    // Eine Freigabe kommt von außen, nicht aus einem Lauf: es gibt keinen fragenden Agenten.
    agentId: null,
    kind: 'approval',
    action: input.action,
    question: input.question,
    context: input.context,
    // Die Knöpfe der Freigabe. Freitext gibt es hier nicht — es gibt nur die zwei Wege.
    options: [mainT()('main.approval.allow'), mainT()('main.approval.deny')],
    expiresAt: new Date(Date.now() + START_REQUEST_TTL_MS).toISOString(),
  })

  log.info('Startanfrage eingegangen — wartet auf Freigabe', {
    id: request.id,
    projectId: input.action.projectId,
    origin: input.action.origin,
    title: input.action.title,
    ticketCount: input.action.ticketIds.length,
  })

  announce(request)
  publishQuestion(request, 'created')
  return request
}

/**
 * Die Systembenachrichtigung. Immer, auch wenn das Fenster vorne ist: eine Freigabe, die
 * keiner sieht, bleibt liegen — und eine, die Enes nie zu Gesicht bekommt, wäre das
 * Gegenteil dessen, was sie leisten soll.
 */
function announce(request: AgentQuestion): void {
  try {
    const action = request.action
    notifyApproval({
      title: action?.title ?? request.question,
      ticketCount: action?.ticketIds.length ?? 0,
    })
  } catch (error) {
    // Eine misslungene Meldung darf die Anfrage nicht verhindern — sie steht in der
    // Datenbank und ist in der Oberfläche sichtbar.
    log.warn('Startanfrage konnte nicht gemeldet werden', describeError(error))
  }
}

export function getRequest(id: string): AgentQuestion | null {
  const found = getQuestion(id)
  return found?.kind === 'approval' ? found : null
}

// ---------------------------------------------------------------------------
// Entscheiden
// ---------------------------------------------------------------------------

/**
 * Enes entscheidet. `allow` führt die Aktion über den vorhandenen Startweg aus, `deny`
 * schließt die Anfrage, ohne irgendetwas zu starten.
 *
 * Zwei Klicks hintereinander starten nichts zweimal: `closeQuestion` greift nur auf einer
 * offenen Zeile, und erst **danach** wird ausgeführt.
 */
export function decide(id: string, decision: ApprovalDecision): AgentQuestion {
  const t = mainT()
  const existing = getQuestion(id)
  if (!existing) throw new Error(t('main.error.questionGone'))
  if (existing.kind !== 'approval') throw new Error(t('main.error.approvalNotAnApproval'))

  if (decision === 'deny') {
    const closed = closeQuestion(id, 'discarded', t('main.approval.deny'))
    if (!closed) throw new Error(t('main.error.questionClosed'))
    log.info('Startanfrage abgelehnt — es wurde nichts gestartet', { id })
    publishQuestion(closed, 'updated')
    return closed
  }

  const action = existing.action
  if (!action) throw new Error(t('main.error.approvalNoAction'))

  const closed = closeQuestion(id, 'answered', t('main.approval.allow'))
  if (!closed) throw new Error(t('main.error.questionClosed'))

  try {
    if (!execute) throw new Error(t('main.error.approvalNoExecutor'))
    const { goalId } = execute(action)
    log.info('Startanfrage freigegeben — Vorhaben gestartet', {
      id,
      goalId,
      origin: action.origin,
      ticketCount: action.ticketIds.length,
    })
    const withResult = setActionResult(id, { goalId })
    const result = withResult ?? closed
    publishQuestion(result, 'updated')
    return result
  } catch (error) {
    // Die Freigabe ist erteilt, der Start misslungen. Das gehört in die Zeile, sonst steht
    // dort „freigegeben" und niemand erfährt, dass nichts läuft.
    const message = error instanceof Error ? error.message : String(error)
    log.error('Freigegebenes Vorhaben konnte nicht gestartet werden', { id, message })
    const withResult = setActionResult(id, { error: message })
    publishQuestion(withResult ?? closed, 'updated')
    throw error
  }
}
