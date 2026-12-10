import { getAgent } from '../db/repositories/agents'
import { getDocument } from '../db/repositories/documents'
import { listAttachmentsForTicket } from '../db/repositories/messages'
import {
  listAnsweredQuestionsForTicket,
  listOpenQuestionsForTicket,
} from '../db/repositories/questions'
import {
  getTicket,
  getTicketByNumber,
  listDependencies,
  listDependents,
  listInheritedAttachments,
  listTicketComments,
  listTickets,
} from '../db/repositories/tickets'
import * as tickets from '../tickets/TicketService'
import { chainAffinity, ticketDuty, type ChainAffinity, type TicketDuty } from './chainAffinity'
import { reportActivity, reportRateLimit, type GoalContext } from './context'
import {
  missingWorkerMessage,
  resolveReviewCandidates,
  resolveWorkerCandidates,
  resolveWorkers,
} from './defaultAgents'
import { WORKER_ROLE_NOTE, buildWorkerPrompt, workerChatLine } from './prompts'
import { clearWaitingForGoal, clearWaiting, markWaiting } from './questionWaiters'
import { GoalAbortedError, runGoalAgent, sleep, throwIfAborted } from './runAgent'
import type { AgentQuestion, AgentRole, ProjectAgent, Ticket } from '@shared/types'
import { mainT } from '../app/settings'

/**
 * So viele Tickets laufen gleichzeitig. Gemessen an Vorhaben mit breiter Ticketschicht: dort
 * waren sechs Tickets gleichzeitig bereit, und die Drosselung auf drei hat die Wanduhrzeit um
 * rund die Hälfte über die reine Agentenzeit gehoben, ohne dass etwas gewonnen war.
 */
const MAX_PARALLEL = 6
/** So oft darf ein Ticket wegen einer gemeldeten Blockade zurück in die Warteschlange. */
const MAX_REQUEUES = 3
/** So oft wird ein Ticket angefasst, bevor es als steckengeblieben gilt. */
const MAX_ATTEMPTS = 5
/** So lange wartet die Phase, bevor sie erneut nach einem freien Agenten sieht. */
const AGENT_WAIT_MS = 5_000
/**
 * So lange wartet die Phase, bevor sie erneut nachsieht, ob eine Rückfrage beantwortet ist.
 * Länger als die Agentenwartezeit — hier hängt es an einem Menschen, nicht an einem Lauf.
 */
const QUESTION_WAIT_MS = 15_000
/** So viele beantwortete Rückfragen gehen in den nächsten Lauf eines Tickets. */
const MAX_ANSWERS_IN_PROMPT = 3

/**
 * Was am automatisch geschlossenen Epic stehen bleibt. Ohne diese Zeile wäre im Verlauf nicht
 * zu erklären, warum die Karte ohne einen einzigen Agentenlauf auf erledigt steht.
 */
const EPIC_CLOSED_COMMENT = [
  'Automatisch geschlossen, ohne eigenen Agentenlauf: Dieses Ticket ist ein Epic — eine',
  'Überschrift über seine Teiltickets, keine eigene Umsetzung. Die Arbeit lag vollständig in',
  'den Teiltickets dieses Vorhabens, und die sind alle erledigt. Deshalb hat die Arbeitsphase',
  'das Epic selbst auf erledigt gesetzt. Es hat kein Agent daran gearbeitet, und am Repository',
  'wurde dafür nichts geändert.',
].join(' ')

type OutcomeKind = 'done' | 'blocked' | 'unfinished' | 'failed' | 'asked'

interface Outcome {
  ticketId: string
  agentId: string
  kind: OutcomeKind
  blockingTicketNumber: number | null
  message: string
}

interface ActiveRun {
  agentId: string
  promise: Promise<Outcome>
}

/**
 * Arbeitet die Tickets eines Vorhabens ab — für beide Modi derselbe Weg. Bereit ist ein
 * Ticket, wenn alle seine Abhängigkeiten erledigt sind; bevorzugt wird, was andere blockiert.
 *
 * Die Phase läuft, bis nichts mehr zu tun ist. Ein misslungener Lauf ist kein Urteil, sondern
 * ein Versuch: das Ticket geht zurück in die Warteschlange und beim nächsten Mal an einen
 * anderen Agenten. Tickets, die währenddessen entstehen, kommen von selbst dazu, und eine
 * Verklemmung wird aufgelöst statt abgeschrieben.
 */
export async function runWorkPhase(ctx: GoalContext): Promise<void> {
  const goal = ctx.goal()
  const projectId = ctx.project.id
  const selectedAgentIds = goal.selectedAgentIds

  if (resolveWorkers(projectId, selectedAgentIds).length === 0) {
    throw new Error(missingWorkerMessage(projectId))
  }

  const spec = goal.specDocumentId ? (getDocument(goal.specDocumentId)?.content ?? null) : null
  const restored = ctx.checkpoint()

  const workset = new Map<string, Ticket>()
  const done = new Set<string>()
  const active = new Map<string, ActiveRun>()
  /** Tickets, die vorerst ruhen — die Phase läuft ohne sie weiter, gibt sie aber nicht auf. */
  const stuck = new Set<string>(restored.stuckTicketIds)
  /** Wer als Vorbedingung schon einmal einen Neuanfang bekommen hat, bekommt keinen zweiten. */
  const revived = new Set<string>(restored.revivedTicketIds)
  /**
   * Tickets, die auf die Antwort zu einer Rückfrage warten. Sie sind **nicht** gescheitert und
   * belegen keinen Platz im Pool — die übrigen Tickets laufen weiter. Der Zustand steht in der
   * Fragentabelle, diese Menge ist nur die Zusammenfassung davon.
   */
  const waiting = new Set<string>()
  /** Wer gefragt hat. Nach der Antwort läuft dasselbe Ticket wieder bei diesem Agenten. */
  const asking: Record<string, string> = {}
  /**
   * Was ein Ticket im Vorhaben ist — festgehalten, sobald es in die Arbeitsmenge kommt. Die
   * Zuweisung verrät das nur bis zum ersten Lauf: danach steht dort der Agent, der es
   * bearbeitet hat. Ein Neustart findet den Stand im Checkpoint wieder.
   */
  const acceptance = new Set<string>(restored.acceptanceTicketIds)
  const requeues: Record<string, number> = { ...restored.requeues }
  const attempts: Record<string, number> = { ...restored.attempts }
  const tried: Record<string, string[]> = { ...restored.triedAgents }

  let waitingLogged = false
  let answerWaitLogged = false

  absorb(false)
  if (workset.size === 0) throw new Error(mainT()('main.error.goalNoTickets'))

  saveCheckpoint()
  ctx.log({
    message: mainT()('main.goalLog.workStart', {
      open: workset.size - done.size,
      total: workset.size,
    }),
    phase: 'work',
  })

  try {
    while (true) {
      throwIfAborted(ctx.signal)
      absorb(true)
      refreshWaiting()
      // Vor der Ticketwahl: ein Epic, dessen Bedingungen erfüllt sind, wird hier geschlossen,
      // statt einen Agenten zu beschäftigen, der daran nichts zu tun hätte.
      if (closeEpics()) saveCheckpoint()

      while (active.size < MAX_PARALLEL) {
        const ticket = pickReady()
        if (!ticket) break
        // Kein freier Agent — nicht das Ticket abschreiben, sondern gleich warten.
        if (!start(ticket)) break
      }

      if (active.size > 0) {
        handle(await Promise.race([...active.values()].map((entry) => entry.promise)))
        saveCheckpoint()
        continue
      }

      const open = pending()
      if (open.length === 0) break

      // Epics gehören nie zur Arbeitsmenge: sie bekommen keinen Agenten, also darf die Phase
      // auch nicht auf einen freien Agenten für sie warten.
      const workable = open.filter(
        (ticket) => !isEpic(ticket) && !stuck.has(ticket.id) && !waiting.has(ticket.id),
      )
      if (workable.length === 0) {
        // Wartende Tickets sind kein Stillstand: die Phase wartet mit, statt sie als
        // gescheitert abzuschreiben. Spätestens der Verfall nach sieben Tagen löst das auf.
        if (waiting.size > 0) {
          await waitForAnswer()
          continue
        }
        parkOpenEpics(open)
        const parked = open.filter((ticket) => !isEpic(ticket))
        if (parked.length > 0) reportStuck(parked)
        break
      }
      if (workable.some(isReady)) {
        await waitForAgent()
        continue
      }
      if (!resolveBlockage(workable)) {
        reportUnresolved(workable)
        break
      }
    }
  } finally {
    // Ein Abbruch darf keine Läufe hinter sich lassen, die noch in die Datenbank schreiben.
    if (active.size > 0) await Promise.allSettled([...active.values()].map((e) => e.promise))
    // Nach dieser Phase betreut niemand mehr die Fortsetzung — sonst gälte ein Ticket für
    // immer als von der Phase übernommen und eine Antwort liefe ins Leere.
    clearWaitingForGoal(goal.id)
    saveCheckpoint()
  }

  ctx.log({
    message: mainT()('main.goalLog.workEnd', { done: done.size, total: workset.size }),
    phase: 'work',
    status: done.size === workset.size ? 'success' : 'failed',
  })

  // --- Arbeitsmenge --------------------------------------------------------

  /**
   * Zieht alle Tickets des Vorhabens nach. Läuft in jedem Durchlauf, damit Tickets, die ein
   * Agent gerade erst angelegt hat, ohne Sonderweg in der Warteschlange landen.
   */
  function absorb(announce: boolean): void {
    for (const ticket of listTickets({ projectId, goalId: goal.id })) {
      if (workset.has(ticket.id)) continue
      workset.set(ticket.id, ticket)
      // Vor dem ersten Lauf: nur jetzt sagt die Zuweisung noch, wer für das Ticket zuständig
      // sein soll — gleich überschreibt sie der Agent, der es bearbeitet.
      if (ticketDuty(ticket, roleOf) === 'acceptance') acceptance.add(ticket.id)

      if (ticket.status === 'done') done.add(ticket.id)
      // Ein Ticket mit offener Rückfrage läuft nicht einfach wieder los — egal, in welchem
      // Status es ein Neustart oder ein Abbruch hinterlassen hat. Sonst wäre die Frage
      // sinnlos geworden und der Agent fragte gleich noch einmal.
      else if (!markWaitingIfAsked(ticket.id) && ticket.status === 'in_progress') {
        reopen(ticket.id)
      }

      if (announce) {
        ctx.log({
          message: mainT()('main.goalLog.ticketQueued', {
            number: ticket.number,
            title: ticket.title,
          }),
          phase: 'work',
          ticketId: ticket.id,
        })
      }
    }
  }

  /**
   * Was noch zu tun ist — frisch aus der Datenbank, weil ein Lauf auch fremde Tickets
   * erledigt haben kann. Erledigtes wandert dabei gleich in die Fertig-Menge.
   */
  function pending(): Ticket[] {
    const open: Ticket[] = []
    for (const id of workset.keys()) {
      if (active.has(id)) continue
      const fresh = getTicket(id)
      if (!fresh) continue
      workset.set(id, fresh)
      if (fresh.status === 'done') done.add(id)
      else open.push(fresh)
    }
    return open
  }

  /**
   * Die Vorgaben des Ticketsets, aus dem das Ticket stammt. Tickets, die ein Agent während
   * des Vorhabens selbst anlegt, haben keinen eigenen Verweis — sie erben die Vorgaben der
   * übrigen Tickets, aber nur wenn diese eindeutig sind. Geraten wird nichts.
   */
  function guidelinesFor(ticket: Ticket): string | null {
    const documentId = ticket.guidelinesDocumentId ?? sharedGuidelinesId()
    if (!documentId) return null
    return getDocument(documentId)?.content ?? null
  }

  function sharedGuidelinesId(): string | null {
    const ids = new Set<string>()
    for (const entry of workset.values()) {
      if (entry.guidelinesDocumentId) ids.add(entry.guidelinesDocumentId)
    }
    return ids.size === 1 ? ([...ids][0] ?? null) : null
  }

  function isReady(ticket: Ticket): boolean {
    return listDependencies(ticket.id).every((id) => getTicket(id)?.status === 'done')
  }

  /** Bereit und blockierend zuerst — sonst wartet der Rest auf ein spätes Ticket. */
  function pickReady(): Ticket | null {
    const ready = pending().filter(
      (ticket) =>
        !isEpic(ticket) && !stuck.has(ticket.id) && !waiting.has(ticket.id) && isReady(ticket),
    )
    if (ready.length === 0) return null

    return ready.sort((a, b) => blockingWeight(b) - blockingWeight(a) || a.number - b.number)[0] ?? null
  }

  function blockingWeight(ticket: Ticket): number {
    return listDependents(ticket.id).filter((id) => workset.has(id) && !done.has(id)).length
  }

  // --- Epics ---------------------------------------------------------------

  function isEpic(ticket: Ticket): boolean {
    return ticket.category === 'epic'
  }

  /**
   * Die Bedingungen eines Epics: seine erfassten Vorbedingungen, und wenn es keine hat, die
   * übrigen Tickets des Vorhabens. Andere Epics zählen nicht mit — sonst warteten zwei Epics
   * ohne Vorbedingungen gegenseitig aufeinander. Tickets, die umgekehrt auf dieses Epic
   * warten (die Abnahme tut das gern), zählen ebenfalls nicht mit, aus demselben Grund.
   */
  function epicConditions(epic: Ticket): Ticket[] {
    const declared = listDependencies(epic.id)
      .map((id) => getTicket(id))
      .filter((entry): entry is Ticket => entry !== null)
    if (declared.length > 0) return declared

    return [...workset.keys()]
      .filter((id) => id !== epic.id)
      .map((id) => getTicket(id))
      .filter(
        (entry): entry is Ticket =>
          entry !== null && !isEpic(entry) && !listDependencies(entry.id).includes(epic.id),
      )
  }

  /**
   * Schließt die Epics, deren Bedingungen erfüllt sind. Ein Epic ist eine Überschrift und
   * keine Arbeit: ein Agent, der es bekommt, schreibt nur in den Kommentar, dass er nichts zu
   * tun hat, und die Karte dreht ihre Runden durch die Warteschlange. Gemessen waren das die
   * teuersten Läufe eines Vorhabens überhaupt.
   */
  function closeEpics(): boolean {
    let closed = false
    for (const ticket of pending()) {
      if (!isEpic(ticket)) continue
      const conditions = epicConditions(ticket)
      // Ein Epic ganz ohne Bedingung wird nicht geschlossen: dann fehlen seine Teiltickets,
      // und das ist ein Befund, keine Erledigung.
      if (conditions.length === 0) continue
      if (conditions.some((entry) => entry.status !== 'done')) continue

      tickets.addComment({ ticketId: ticket.id, authorType: 'agent', content: EPIC_CLOSED_COMMENT })
      const updated = tickets.update(ticket.id, { status: 'done' })
      workset.set(updated.id, updated)
      done.add(updated.id)
      stuck.delete(updated.id)
      closed = true

      ctx.log({
        message: mainT()('main.goalLog.epicClosed', {
          number: ticket.number,
          title: ticket.title,
          count: conditions.length,
        }),
        phase: 'work',
        ticketId: ticket.id,
        status: 'success',
      })
    }
    return closed
  }

  /**
   * Am Ende der Phase noch offene Epics: ihre Bedingungen sind nicht erfüllt, sonst wären sie
   * geschlossen. Sie bekommen trotzdem keinen Agenten — sie bleiben liegen, mit Begründung.
   */
  function parkOpenEpics(open: readonly Ticket[]): void {
    for (const ticket of open) {
      if (!isEpic(ticket) || stuck.has(ticket.id)) continue
      const waitingFor = epicConditions(ticket)
        .filter((entry) => entry.status !== 'done')
        .map((entry) => `#${entry.number}`)
      markStuck(
        ticket,
        null,
        waitingFor.length > 0
          ? `Epic ohne eigene Umsetzung — es wird geschlossen, sobald ${waitingFor.join(', ')} erledigt ist`
          : 'Epic ohne eigene Umsetzung und ohne Teiltickets, die es zusammenfassen könnte',
      )
    }
  }

  // --- Agentenwahl ---------------------------------------------------------

  /**
   * Was ein Ticket im Vorhaben ist. Die Arbeitsmenge hält das beim ersten Sehen fest, weil die
   * Zuweisung es nur bis zum ersten Lauf verrät; fehlt der Eintrag, entscheidet die Zuweisung.
   */
  function dutyOf(ticket: Ticket): TicketDuty {
    return acceptance.has(ticket.id) ? 'acceptance' : ticketDuty(ticket, roleOf)
  }

  /**
   * Der Kandidatenkreis eines Tickets — hier und nur hier wird entschieden, wer dafür
   * überhaupt in Frage kommt. Eine Abnahme gehört den Prüfrollen (`reviewer`, `pm`,
   * `planner`), ein Umsetzungsticket den Umsetzern. Ohne diese Unterscheidung wäre ein
   * Abnahmeticket, das einem `pm` zugewiesen ist, in der Arbeitsphase gar kein Kandidat —
   * und läge für immer liegen.
   */
  function candidates(ticket: Ticket): ProjectAgent[] {
    return dutyOf(ticket) === 'acceptance'
      ? resolveReviewCandidates(projectId, selectedAgentIds)
      : resolveWorkerCandidates(projectId, selectedAgentIds)
  }

  /**
   * `includeStopped` entscheidet, wen der Kreis umfasst: für die Wahl eines Agenten zählen
   * gestoppte nicht mit, für die Frage „hat es wirklich jeder einmal versucht?" dagegen schon.
   */
  function circleOf(list: readonly ProjectAgent[], includeStopped: boolean): ProjectAgent[] {
    return includeStopped ? [...list] : list.filter((agent) => !agent.stopped)
  }

  /**
   * Ob jeder Agent, der dieses Ticket überhaupt übernehmen dürfte, es einmal in der Hand
   * hatte. Maßstab ist derselbe Kreis, aus dem `allowedAgents()` wählt — sonst wartete ein
   * Ticket auf Agenten, die dafür nie in Frage kommen, und würde nie geparkt.
   */
  function everyAgentTried(ticket: Ticket): boolean {
    const list = tried[ticket.id] ?? []
    const circle = allowedAgents(ticket, affinityFor(ticket), true)
    if (!Array.isArray(circle)) return true
    return circle.every((agent) => list.includes(agent.id))
  }

  /** Wie viele Läufe dieser Agent gerade hat — 0 heißt frei. */
  function load(agentId: string): number {
    return [...active.values()].filter((entry) => entry.agentId === agentId).length
  }

  function roleOf(agentId: string): AgentRole | null {
    return getAgent(agentId)?.role ?? null
  }

  /** Frisch aus der Datenbank: ob eine Vorbedingung erledigt ist, entscheidet die Wahl. */
  function dependenciesOf(ticketId: string): Ticket[] {
    return listDependencies(ticketId)
      .map((id) => getTicket(id) ?? workset.get(id))
      .filter((entry): entry is Ticket => entry != null)
  }

  /**
   * Wen die Abhängigkeitskette für dieses Ticket nahelegt — und wen sie sperrt, weil er die
   * Arbeit gebaut hat, die hier geprüft werden soll.
   */
  function affinityFor(ticket: Ticket): ChainAffinity {
    return chainAffinity({
      ticket,
      duty: dutyOf(ticket),
      dependencies: dependenciesOf(ticket.id),
      worksetTickets: [...workset.values()],
      dependenciesOf,
      roleOf,
    })
  }

  /**
   * Beim ersten Anlauf hat der Zuständige des Tickets Vorrang, danach der Agent, der die
   * Vorbedingungen gebaut hat: seine Sitzung ist warm. Bei einem weiteren Anlauf bekommt das
   * Ticket einen anderen Agenten als zuletzt — wer schon gescheitert ist, scheitert meist wieder.
   */
  function chooseAgent(
    ticket: Ticket,
    available: readonly ProjectAgent[],
    preferredAgentId: string | null,
  ): ProjectAgent | null {
    if (available.length === 0) return null

    // Nach einer beantworteten Rückfrage läuft das Ticket wieder bei dem Agenten, der gefragt
    // hat: seine CLI-Session ist noch warm, und er weiß, worauf er gewartet hat.
    const asked = asking[ticket.id]
    if (asked) {
      const sameAgent = available.find((agent) => agent.id === asked)
      if (sameAgent) {
        delete asking[ticket.id]
        return sameAgent
      }
    }

    const list = tried[ticket.id] ?? []
    if (list.length === 0 && ticket.assignedAgentId) {
      const assigned = available.find((agent) => agent.id === ticket.assignedAgentId)
      if (assigned) return assigned
    }

    // Die Kettentreue ist eine Bevorzugung, kein Zwang: nur beim ersten Anlauf, nur wenn der
    // Agent überhaupt in Frage kommt, und nur wenn er frei ist — ein belegter Agent hätte von
    // seiner warmen Sitzung nichts, weil ein zweiter Lauf im selben Scope kalt startet.
    if (list.length === 0 && preferredAgentId) {
      const chained = available.find((agent) => agent.id === preferredAgentId)
      if (chained && load(chained.id) === 0) return chained
    }

    const last = list[list.length - 1] ?? null
    const untried = available.filter((agent) => !list.includes(agent.id))
    const fresh = untried.length > 0 ? untried : available.filter((agent) => agent.id !== last)
    const pool = fresh.length > 0 ? fresh : [...available]

    return [...pool].sort((a, b) => load(a.id) - load(b.id))[0] ?? null
  }

  /**
   * Wartet, bis eine Rückfrage beantwortet, verworfen oder verfallen ist. Kostet nichts: es
   * läuft dabei kein Claude-Prozess, nur diese Schleife sieht alle paar Sekunden nach.
   */
  async function waitForAnswer(): Promise<void> {
    if (!answerWaitLogged) {
      ctx.log({
        message: mainT()('main.goalLog.waitingForAnswer', { count: waiting.size }),
        phase: 'work',
      })
      answerWaitLogged = true
    }
    await sleep(QUESTION_WAIT_MS, ctx.signal)
  }

  /**
   * Trägt ein Ticket als wartend ein, wenn dazu eine Frage offen ist. Liefert `false`, wenn
   * keine offen ist — dann ist das Ticket gewöhnliche Arbeit.
   */
  function markWaitingIfAsked(ticketId: string): boolean {
    // Nur Rückfragen lassen ein Ticket warten. Eine Freigabe hängt an keinem Ticket und
    // hätte auch keinen fragenden Agenten, auf den die Arbeitsphase warten könnte.
    const open = listOpenQuestionsForTicket(ticketId).filter(
      (question) => question.agentId !== null,
    )
    const first = open[0]
    if (!first || first.agentId === null) return false

    waiting.add(ticketId)
    asking[ticketId] = first.agentId
    markWaiting(ticketId, goal.id)
    return true
  }

  /** Antwort da, verworfen oder verfallen → das Ticket ist wieder gewöhnliche Arbeit. */
  function refreshWaiting(): void {
    for (const ticketId of [...waiting]) {
      if (listOpenQuestionsForTicket(ticketId).length > 0) continue

      waiting.delete(ticketId)
      clearWaiting(ticketId)
      answerWaitLogged = false
      reopen(ticketId)

      const ticket = workset.get(ticketId) ?? getTicket(ticketId)
      if (ticket) {
        ctx.log({
          message: mainT()('main.goalLog.questionClosed', { number: ticket.number }),
          phase: 'work',
          ticketId,
        })
      }
    }
  }

  async function waitForAgent(): Promise<void> {
    if (!waitingLogged) {
      ctx.log({
        message: mainT()('main.goalLog.waitingForAgent'),
        phase: 'work',
      })
      waitingLogged = true
    }
    await sleep(AGENT_WAIT_MS, ctx.signal)
  }

  // --- Ausführung ----------------------------------------------------------

  /**
   * Warum eine Abnahme niemanden findet. Beides führt dazu, dass das Ticket liegen bleibt,
   * aber aus gegensätzlichen Gründen — und das muss im Protokoll unterscheidbar sein, sonst
   * liest sich ein zu enger Kandidatenkreis wie ein Vorhaben voller Selbstprüfer.
   */
  type NoAgentReason = 'noReviewer' | 'allBuilders'

  /**
   * Wer dieses Ticket jetzt übernehmen darf. Grundlage ist der Kandidatenkreis der Pflicht;
   * davon fällt weg, wer die geprüfte Arbeit selbst gebaut hat — niemand prüft seine eigene
   * Arbeit. Bleibt für eine Abnahme kein Prüfer übrig, springt ein unbeteiligter Umsetzer
   * ein, bevor das Ticket liegen bleibt.
   *
   * Eine leere Liste heißt „gerade ist niemand frei"; eine `NoAgentReason` heißt „hier wird
   * nie jemand frei werden".
   */
  function allowedAgents(
    ticket: Ticket,
    affinity: ChainAffinity,
    includeStopped = false,
  ): ProjectAgent[] | NoAgentReason {
    const uninvolved = (list: readonly ProjectAgent[]): ProjectAgent[] =>
      list.filter((entry) => !affinity.excludedAgentIds.includes(entry.id))

    const circle = circleOf(candidates(ticket), includeStopped)
    if (dutyOf(ticket) !== 'acceptance') return uninvolved(circle)

    // Ab hier ist `circle` der Kreis der freigegebenen Prüfer dieses Vorhabens.
    const freeReviewers = uninvolved(circle)
    if (freeReviewers.length > 0) return freeReviewers

    // Kein unbeteiligter Prüfer übrig: ein Umsetzer, der an der geprüften Arbeit nicht
    // beteiligt war, nimmt lieber ab, als dass die Abnahme niemand macht.
    const workers = circleOf(resolveWorkerCandidates(projectId, selectedAgentIds), includeStopped)
    const freeWorkers = uninvolved(workers)
    if (freeWorkers.length > 0) return freeWorkers

    // Niemand da, der auch nur theoretisch könnte: das ist kein Grund zum Parken, sondern
    // ein Grund zum Warten — ein gestoppter Agent kann jederzeit wieder freigegeben werden.
    if (circle.length === 0 && workers.length === 0) return []
    return circle.length === 0 ? 'noReviewer' : 'allBuilders'
  }

  /** `false` heißt nur: gerade ist kein Agent frei. Das Ticket bleibt unangetastet. */
  function start(ticket: Ticket): boolean {
    const affinity = affinityFor(ticket)
    const allowed = allowedAgents(ticket, affinity)
    if (!Array.isArray(allowed)) {
      markStuck(
        ticket,
        null,
        allowed === 'noReviewer'
          ? mainT()('main.goalLog.parkedNoReviewer')
          : mainT()('main.goalLog.parkedAllBuilders'),
      )
      return false
    }

    const agent = chooseAgent(ticket, allowed, affinity.preferredAgentId)
    if (!agent) return false

    const attempt = (attempts[ticket.id] ?? 0) + 1
    const current = tickets.update(ticket.id, { status: 'in_progress', assignedAgentId: agent.id })
    workset.set(current.id, current)
    tried[current.id] = [...(tried[current.id] ?? []), agent.id]
    active.set(current.id, { agentId: agent.id, promise: execute(current, agent, attempt) })
    waitingLogged = false

    ctx.log({
      message:
        attempt === 1
          ? mainT()('main.goalLog.ticketStarted', {
              number: current.number,
              title: current.title,
            })
          : mainT()('main.goalLog.ticketRetried', {
              number: current.number,
              title: current.title,
              attempt,
            }),
      phase: 'work',
      agentId: agent.id,
      ticketId: current.id,
    })
    // Sichtbar machen, dass die Kette gehalten hat — sonst sieht man der Übersicht nicht an,
    // warum dieses Ticket bei diesem Agenten liegt.
    if (agent.id === affinity.preferredAgentId && affinity.preferredFromTicketNumber !== null) {
      ctx.log({
        message: mainT()('main.goalLog.ticketChained', {
          number: current.number,
          dependency: affinity.preferredFromTicketNumber,
        }),
        phase: 'work',
        agentId: agent.id,
        ticketId: current.id,
      })
    }
    saveCheckpoint()
    return true
  }

  async function execute(ticket: Ticket, agent: ProjectAgent, attempt: number): Promise<Outcome> {
    try {
      const result = await runGoalAgent({
        goalId: goal.id,
        project: ctx.project,
        agent,
        roleNote: WORKER_ROLE_NOTE,
        prompt: buildWorkerPrompt({
          ticket,
          spec,
          guidelines: guidelinesFor(ticket),
          otherTickets: [...workset.values()].filter((entry) => entry.id !== ticket.id),
          dependencies: listDependencies(ticket.id)
            .map((id) => getTicket(id))
            .filter((entry): entry is Ticket => entry !== null),
          attachments: listAttachmentsForTicket(ticket.id),
          inheritedAttachments: listInheritedAttachments(ticket),
          attempt,
          lastComment: attempt > 1 ? lastComment(ticket.id) : null,
          answeredQuestions: answeredQuestions(ticket.id),
        }),
        label: 'goal-worker',
        ticketId: ticket.id,
        chatLine: workerChatLine(ticket),
        signal: ctx.signal,
        onRateLimit: reportRateLimit(ctx, 'work', agent.id, `Ticket #${ticket.number}`),
        onActivity: reportActivity(goal.id, agent.id, ticket.id),
      })

      // Vor allem anderen: ein Lauf, der eine Rückfrage hinterlassen hat, ist nicht
      // gescheitert und nicht fertig — er wartet.
      if (result.questionIds.length > 0 && listOpenQuestionsForTicket(ticket.id).length > 0) {
        return {
          ticketId: ticket.id,
          agentId: agent.id,
          kind: 'asked',
          blockingTicketNumber: null,
          message: mainT()('main.goalLog.ticketAsked', { number: ticket.number }),
        }
      }

      const report = result.report
      if (report?.kind === 'blocked_by') {
        return {
          ticketId: ticket.id,
          agentId: agent.id,
          kind: 'blocked',
          blockingTicketNumber: report.blockingTicketNumber,
          message: report.summary ?? mainT()('main.goalLog.ticketBlocked', { number: ticket.number }),
        }
      }

      // Erledigt ist ein Ticket nur, wenn das Werkzeug den Status gesetzt hat.
      const fresh = getTicket(ticket.id)
      if (fresh?.status === 'done') {
        return {
          ticketId: ticket.id,
          agentId: agent.id,
          kind: 'done',
          blockingTicketNumber: null,
          message: mainT()('main.goalLog.ticketDone', { number: ticket.number }),
        }
      }

      return {
        ticketId: ticket.id,
        agentId: agent.id,
        kind: 'unfinished',
        blockingTicketNumber: null,
        message: mainT()('main.goalLog.ticketUnfinished', { number: ticket.number }),
      }
    } catch (error) {
      return {
        ticketId: ticket.id,
        agentId: agent.id,
        kind: 'failed',
        blockingTicketNumber: null,
        message:
          error instanceof GoalAbortedError
            ? mainT()('main.goalLog.ticketAborted', { number: ticket.number })
            : mainT()('main.goalLog.ticketFailed', {
                number: ticket.number,
                reason: (error as Error).message,
              }),
      }
    }
  }

  /** Die letzte Begründung am Ticket — sie erspart dem nächsten Agenten denselben Irrweg. */
  function lastComment(ticketId: string): string | null {
    const comments = listTicketComments(ticketId)
    return comments[comments.length - 1]?.content ?? null
  }

  // --- Ergebnisse ----------------------------------------------------------

  function handle(outcome: Outcome): void {
    active.delete(outcome.ticketId)
    const ticket = workset.get(outcome.ticketId)
    if (!ticket) return

    // Nach einem Abbruch ist nichts mehr zu bewerten — das Ticket bleibt schlicht offen.
    if (ctx.signal.aborted && outcome.kind !== 'done') {
      reopen(ticket.id)
      return
    }

    switch (outcome.kind) {
      case 'done':
        done.add(ticket.id)
        ctx.log({
          message: outcome.message,
          phase: 'work',
          agentId: outcome.agentId,
          ticketId: ticket.id,
          status: 'success',
        })
        return
      case 'asked':
        handleAsked(ticket, outcome)
        return
      case 'blocked':
        handleBlocked(ticket, outcome)
        return
      default:
        registerAttempt(ticket, outcome.agentId, outcome.message)
    }
  }

  /**
   * Eine Rückfrage kostet keinen Versuch und setzt das Ticket nicht zurück: es **bleibt in
   * Arbeit**, bis die Frage beantwortet ist. Der Pool wird dabei nicht belegt — der Lauf ist
   * beendet, der Platz ist frei, die übrigen Tickets laufen weiter.
   */
  function handleAsked(ticket: Ticket, outcome: Outcome): void {
    waiting.add(ticket.id)
    asking[ticket.id] = outcome.agentId
    markWaiting(ticket.id, goal.id)
    answerWaitLogged = false

    ctx.log({
      message: outcome.message,
      phase: 'work',
      agentId: outcome.agentId,
      ticketId: ticket.id,
    })
  }

  /** Die beantworteten und verfallenen Fragen dieses Tickets für den nächsten Lauf. */
  function answeredQuestions(ticketId: string): AgentQuestion[] {
    const answered = listAnsweredQuestionsForTicket(ticketId)
    return answered.slice(-MAX_ANSWERS_IN_PROMPT)
  }

  /**
   * Ein Lauf ohne `done` ist ein verbrauchter Versuch, kein Urteil: das Ticket geht zurück
   * in die Warteschlange und beim nächsten Mal an einen anderen Agenten.
   */
  function registerAttempt(ticket: Ticket, agentId: string, message: string): void {
    const count = (attempts[ticket.id] ?? 0) + 1
    attempts[ticket.id] = count
    reopen(ticket.id)

    if (count >= MAX_ATTEMPTS && everyAgentTried(ticket)) {
      markStuck(ticket, agentId, `${message} — ${count} Versuche mit allen freigegebenen Agenten`)
      return
    }

    ctx.log({
      message: mainT()('main.goalLog.attempt', { message, count, max: MAX_ATTEMPTS }),
      phase: 'work',
      agentId,
      ticketId: ticket.id,
      status: 'failed',
    })
  }

  function markStuck(ticket: Ticket, agentId: string | null, reason: string): void {
    stuck.add(ticket.id)
    reopen(ticket.id)
    ctx.log({
      message: mainT()('main.goalLog.ticketParked', {
        number: ticket.number,
        title: ticket.title,
        reason,
      }),
      phase: 'work',
      agentId,
      ticketId: ticket.id,
      status: 'failed',
    })
  }

  function handleBlocked(ticket: Ticket, outcome: Outcome): void {
    const number = outcome.blockingTicketNumber
    const blocking = number === null ? null : getTicketByNumber(projectId, number)

    if (!blocking || blocking.id === ticket.id) {
      registerAttempt(
        ticket,
        outcome.agentId,
        `Ticket #${ticket.number} meldet eine Blockade ohne gültiges Ticket`,
      )
      return
    }

    if (!workset.has(blocking.id)) {
      workset.set(blocking.id, blocking)
      if (blocking.goalId !== goal.id) tickets.update(blocking.id, { goalId: goal.id })
      if (blocking.status === 'done') done.add(blocking.id)
      ctx.log({
        message: mainT()('main.goalLog.blockerAdded', {
          number: blocking.number,
          title: blocking.title,
        }),
        phase: 'work',
        ticketId: blocking.id,
      })
    }

    // Die Abhängigkeit bleibt bestehen — beim nächsten Lauf wird nicht wieder blind gestartet.
    const existing = listDependencies(ticket.id)
    if (!existing.includes(blocking.id)) {
      tickets.setDependencies(ticket.id, [...existing, blocking.id])
    }

    const count = (requeues[ticket.id] ?? 0) + 1
    requeues[ticket.id] = count
    reopen(ticket.id)

    if (count > MAX_REQUEUES) {
      markStuck(
        ticket,
        outcome.agentId,
        `nach ${MAX_REQUEUES} Wiedervorlagen immer noch auf #${blocking.number} wartend`,
      )
      return
    }

    ctx.log({
      message: mainT()('main.goalLog.ticketWaits', {
        number: ticket.number,
        blocking: blocking.number,
        count,
      }),
      phase: 'work',
      agentId: outcome.agentId,
      ticketId: ticket.id,
    })
  }

  // --- Verklemmungen -------------------------------------------------------

  /**
   * Nichts ist bereit, aber es ist noch etwas offen. Statt aufzugeben wird die Ursache
   * beseitigt: fehlende Vorbedingungen kommen ins Vorhaben, liegengebliebene bekommen
   * Vorrang, und ein Ringschluss wird an seiner schwächsten Kante aufgetrennt.
   */
  function resolveBlockage(open: readonly Ticket[]): boolean {
    const order = [...open].sort((a, b) => a.number - b.number)

    for (const ticket of order) {
      for (const depId of listDependencies(ticket.id)) {
        const dep = getTicket(depId)
        if (!dep) {
          dropDependency(
            ticket,
            depId,
            `Ticket #${ticket.number} hing an einer Vorbedingung, die es nicht mehr gibt — die Abhängigkeit wurde entfernt`,
          )
          return true
        }
        if (dep.status === 'done' || workset.has(dep.id)) continue

        workset.set(dep.id, dep)
        if (dep.goalId !== goal.id) tickets.update(dep.id, { goalId: goal.id })
        ctx.log({
          message: mainT()('main.goalLog.dependencyPulled', {
            number: dep.number,
            title: dep.title,
            target: ticket.number,
          }),
          phase: 'work',
          ticketId: dep.id,
        })
        return true
      }
    }

    for (const ticket of order) {
      for (const depId of listDependencies(ticket.id)) {
        if (!stuck.has(depId) || revived.has(depId)) continue
        const dep = getTicket(depId)
        if (!dep) continue

        stuck.delete(depId)
        revived.add(depId)
        attempts[depId] = 0
        tried[depId] = []
        requeues[depId] = 0
        ctx.log({
          message: mainT()('main.goalLog.dependencyPrioritised', {
            number: dep.number,
            title: dep.title,
            target: ticket.number,
          }),
          phase: 'work',
          ticketId: dep.id,
        })
        return true
      }
    }

    const cycle = findCycle()
    if (cycle) {
      breakCycle(cycle)
      return true
    }
    return false
  }

  /** Erster gefundener Ring in den offenen Abhängigkeiten, als Pfad `a → b → … → a`. */
  function findCycle(): string[] | null {
    const nodes = new Set<string>()
    for (const id of workset.keys()) {
      if (!done.has(id) && getTicket(id)) nodes.add(id)
    }

    const state = new Map<string, 'open' | 'closed'>()
    const path: string[] = []

    const visit = (id: string): string[] | null => {
      state.set(id, 'open')
      path.push(id)
      for (const depId of listDependencies(id)) {
        if (!nodes.has(depId)) continue
        const mark = state.get(depId)
        if (mark === 'open') return path.slice(path.indexOf(depId))
        if (!mark) {
          const cycle = visit(depId)
          if (cycle) return cycle
        }
      }
      path.pop()
      state.set(id, 'closed')
      return null
    }

    for (const id of nodes) {
      if (state.get(id)) continue
      const cycle = visit(id)
      if (cycle) return cycle
    }
    return null
  }

  /** Die Kante mit der geringsten Berechtigung fällt: die des Tickets mit der wenigsten Vorarbeit. */
  function breakCycle(cycle: readonly string[]): void {
    const members = cycle
      .map((id) => workset.get(id) ?? getTicket(id))
      .filter((entry): entry is Ticket => entry !== null && entry !== undefined)
    if (members.length === 0) return

    const openDependencies = (ticket: Ticket): number =>
      listDependencies(ticket.id).filter((id) => getTicket(id)?.status !== 'done').length

    const weakest = [...members].sort(
      (a, b) => openDependencies(a) - openDependencies(b) || a.number - b.number,
    )[0]
    if (!weakest) return

    const index = cycle.indexOf(weakest.id)
    const successorId = cycle[(index + 1) % cycle.length]
    if (!successorId || successorId === weakest.id) return
    const successor = getTicket(successorId)

    const ring = members.map((entry) => `#${entry.number}`).join(' → ')
    dropDependency(
      weakest,
      successorId,
      mainT()('main.goalLog.cycleBroken', {
        ring,
        first: members[0]?.number ?? '',
        from: weakest.number,
        to: successor?.number ?? successorId,
      }),
    )
  }

  function dropDependency(ticket: Ticket, dependencyId: string, message: string): void {
    const rest = listDependencies(ticket.id).filter((id) => id !== dependencyId)
    tickets.setDependencies(ticket.id, rest)
    ctx.log({ message, phase: 'work', ticketId: ticket.id })
  }

  // --- Abschluss -----------------------------------------------------------

  function reportStuck(open: readonly Ticket[]): void {
    if (open.length === 0) return
    const list = open.map((ticket) => `#${ticket.number} „${ticket.title}"`).join(', ')
    ctx.log({
      message: mainT()('main.goalLog.stuck', {
        count: open.length,
        list,
        max: MAX_ATTEMPTS,
      }),
      phase: 'work',
      status: 'failed',
    })
  }

  function reportUnresolved(open: readonly Ticket[]): void {
    const list = open
      .map((ticket) => {
        const blockers = listDependencies(ticket.id)
          .map((id) => getTicket(id))
          .filter((entry): entry is Ticket => entry !== null && entry.status !== 'done')
          .map((entry) => `#${entry.number}`)
        return mainT()('main.goalLog.waitsFor', {
          number: ticket.number,
          title: ticket.title,
          blockers: blockers.join(', ') || mainT()('main.goalLog.nothingFound'),
        })
      })
      .join('; ')
    ctx.log({
      message: mainT()('main.goalLog.unresolved', { list }),
      phase: 'work',
      status: 'failed',
    })
  }

  function reopen(ticketId: string): void {
    const ticket = getTicket(ticketId)
    if (!ticket || ticket.status === 'done') return
    if (ticket.status === 'open') {
      workset.set(ticket.id, ticket)
      return
    }
    const updated = tickets.update(ticketId, { status: 'open' })
    workset.set(updated.id, updated)
  }

  function saveCheckpoint(): void {
    ctx.patchCheckpoint({
      ticketIds: [...workset.keys()],
      doneTicketIds: [...done],
      totalTickets: workset.size,
      completedTickets: done.size,
      activeTickets: [...active.entries()].map(([ticketId, entry]) => ({
        ticketId,
        agentId: entry.agentId,
      })),
      requeues,
      attempts,
      triedAgents: tried,
      stuckTicketIds: [...stuck],
      revivedTicketIds: [...revived],
      acceptanceTicketIds: [...acceptance],
    })
  }
}
