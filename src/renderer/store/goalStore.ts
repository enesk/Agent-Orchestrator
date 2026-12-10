import { create } from 'zustand'
import type { IpcRequest } from '@shared/ipc-contract'
import type { ArchivedGoal, Goal, GoalLogEntry, Ticket } from '@shared/types'
import { toErrorMessage } from './errorMessage'
import { useTicketStore } from './ticketStore'

/** So viele Protokollzeilen werden beim Öffnen eines Vorhabens nachgeladen. */
const LOG_LIMIT = 500

/** Was ein Agent gerade an einem Ticket tut — flüchtig, steht bewusst in keinem Checkpoint. */
export interface GoalActivity {
  agentId: string
  /** Beschriftung des laufenden Werkzeugs; `null`, solange der Agent überlegt. */
  tool: string | null
  since: string
}

interface GoalState {
  projectId: string | null
  goals: Goal[]
  selectedId: number | null
  /** Protokoll je Vorhaben, älteste Zeile zuerst. */
  logs: Record<number, GoalLogEntry[]>
  /** Je Vorhaben und Ticket die letzte Meldung, was der Agent gerade tut. */
  activity: Record<number, Record<string, GoalActivity>>
  /** Tickets, die das Board für ein neues Vorhaben vorgemerkt hat. */
  draftTicketIds: string[]
  /** Das Archiv des Projekts, zuletzt archiviertes Vorhaben zuerst. */
  archived: ArchivedGoal[]
  /** Die Tickets je archiviertem Vorhaben — nachgeladen, wenn es aufgeklappt wird. */
  archivedTickets: Record<number, Ticket[]>
  loading: boolean
  archiveLoading: boolean
  logLoading: boolean
  error: string | null
  archiveError: string | null
  logError: string | null

  load: (projectId: string | null) => Promise<void>
  select: (goalId: number | null) => Promise<void>
  startFromDescription: (input: IpcRequest<'goals', 'startFromDescription'>) => Promise<Goal>
  startFromTickets: (input: IpcRequest<'goals', 'startFromTickets'>) => Promise<Goal>
  cancel: (goalId: number) => Promise<void>
  retry: (goalId: number) => Promise<void>
  loadArchive: (projectId: string | null) => Promise<void>
  loadArchivedTickets: (goalId: number) => Promise<void>
  archive: (goalId: number) => Promise<void>
  unarchive: (goalId: number) => Promise<void>
  purge: (goalId: number) => Promise<void>
  setDraftTickets: (ticketIds: string[]) => void
  subscribe: () => () => void
}

function sortGoals(goals: Goal[]): Goal[] {
  return [...goals].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)
}

function mergeGoal(goals: Goal[], goal: Goal): Goal[] {
  const index = goals.findIndex((item) => item.id === goal.id)
  if (index === -1) return sortGoals([...goals, goal])
  const next = [...goals]
  next[index] = goal
  return sortGoals(next)
}

export const useGoalStore = create<GoalState>((set, get) => ({
  projectId: null,
  goals: [],
  selectedId: null,
  logs: {},
  activity: {},
  draftTicketIds: [],
  archived: [],
  archivedTickets: {},
  loading: false,
  archiveLoading: false,
  logLoading: false,
  error: null,
  archiveError: null,
  logError: null,

  load: async (projectId) => {
    set({
      projectId,
      loading: true,
      error: null,
      goals: [],
      logs: {},
      activity: {},
      selectedId: null,
      logError: null,
      archived: [],
      archivedTickets: {},
      archiveError: null,
    })
    if (!projectId) {
      set({ loading: false })
      return
    }
    try {
      const goals = await window.api.goals.list({ projectId })
      if (get().projectId !== projectId) return
      set({ goals: sortGoals(goals), loading: false })
    } catch (error) {
      if (get().projectId !== projectId) return
      set({ goals: [], loading: false, error: toErrorMessage(error) })
    }
  },

  select: async (goalId) => {
    set({ selectedId: goalId, logError: null })
    if (goalId === null) return
    set({ logLoading: true })
    try {
      const entries = await window.api.goals.log({ goalId, limit: LOG_LIMIT })
      if (get().selectedId !== goalId) return
      set({ logs: { ...get().logs, [goalId]: sortLog(entries) }, logLoading: false })
    } catch (error) {
      if (get().selectedId !== goalId) return
      set({ logLoading: false, logError: toErrorMessage(error) })
    }
  },

  startFromDescription: async (input) => {
    const goal = await window.api.goals.startFromDescription(input)
    set({ goals: mergeGoal(get().goals, goal), error: null })
    await get().select(goal.id)
    return goal
  },

  startFromTickets: async (input) => {
    const goal = await window.api.goals.startFromTickets(input)
    set({ goals: mergeGoal(get().goals, goal), error: null, draftTicketIds: [] })
    await get().select(goal.id)
    return goal
  },

  cancel: async (goalId) => {
    const goal = await window.api.goals.cancel({ id: goalId })
    set({ goals: mergeGoal(get().goals, goal), error: null })
  },

  retry: async (goalId) => {
    const goal = await window.api.goals.retry({ id: goalId })
    set({ goals: mergeGoal(get().goals, goal), error: null })
    await get().select(goal.id)
  },

  loadArchive: async (projectId) => {
    if (!projectId) {
      set({ archived: [], archivedTickets: {}, archiveLoading: false, archiveError: null })
      return
    }
    set({ archiveLoading: true, archiveError: null })
    try {
      const archived = await window.api.goals.listArchived({ projectId })
      if (get().projectId !== projectId) return
      set({ archived, archiveLoading: false })
    } catch (error) {
      if (get().projectId !== projectId) return
      set({ archived: [], archiveLoading: false, archiveError: toErrorMessage(error) })
    }
  },

  /** Beim Aufklappen eines Archiveintrags — `tickets.list` blendet genau diese Tickets aus. */
  loadArchivedTickets: async (goalId) => {
    if (get().archivedTickets[goalId]) return
    try {
      const tickets = await window.api.goals.archivedTickets({ goalId })
      set({ archivedTickets: { ...get().archivedTickets, [goalId]: tickets } })
    } catch (error) {
      set({ archiveError: toErrorMessage(error) })
    }
  },

  /**
   * Räumt ein Vorhaben weg. Die Tickets verlassen das Board über `goal.changed`, dort hört
   * der Ticket-Store mit — hier wird nur das Archiv nachgezogen.
   */
  archive: async (goalId) => {
    const goal = await window.api.goals.archive({ id: goalId })
    set({
      goals: get().goals.filter((entry) => entry.id !== goal.id),
      selectedId: get().selectedId === goal.id ? null : get().selectedId,
      error: null,
    })
    await get().loadArchive(goal.projectId)
  },

  /**
   * Holt ein Vorhaben zurück. Die Ticketliste wird hier ausdrücklich neu geladen: Ein
   * Ereignis „nicht mehr archiviert" wäre für das Board nicht von jedem anderen
   * Vorhaben-Update zu unterscheiden.
   */
  unarchive: async (goalId) => {
    const goal = await window.api.goals.unarchive({ id: goalId })
    const archivedTickets = { ...get().archivedTickets }
    delete archivedTickets[goalId]
    set({
      goals: mergeGoal(get().goals, goal),
      archived: get().archived.filter((entry) => entry.goal.id !== goalId),
      archivedTickets,
      error: null,
    })
    const tickets = useTicketStore.getState()
    if (tickets.projectId === goal.projectId) await tickets.load(goal.projectId)
  },

  /** Endgültig löschen. Die Tickets meldet der Hauptprozess als entfernt. */
  purge: async (goalId) => {
    await window.api.goals.purge({ id: goalId })
    const archivedTickets = { ...get().archivedTickets }
    delete archivedTickets[goalId]
    const logs = { ...get().logs }
    delete logs[goalId]
    set({
      archived: get().archived.filter((entry) => entry.goal.id !== goalId),
      archivedTickets,
      logs,
      archiveError: null,
    })
  },

  setDraftTickets: (draftTicketIds) => set({ draftTicketIds }),

  subscribe: () => {
    const offChanged = window.api.on('goal.changed', (payload) => {
      const state = get()
      if (payload.projectId !== state.projectId) return

      if (payload.action === 'removed' || !payload.goal) {
        const logs = { ...state.logs }
        delete logs[payload.goalId]
        const activity = { ...state.activity }
        delete activity[payload.goalId]
        set({
          goals: state.goals.filter((goal) => goal.id !== payload.goalId),
          logs,
          activity,
          selectedId: state.selectedId === payload.goalId ? null : state.selectedId,
        })
        return
      }

      // Ein archiviertes Vorhaben gehört ins Archiv und in keine aktive Liste — auch
      // dann, wenn die Engine es gerade selbst weggeräumt hat.
      if (payload.goal.archivedAt) {
        set({
          goals: state.goals.filter((goal) => goal.id !== payload.goalId),
          selectedId: state.selectedId === payload.goalId ? null : state.selectedId,
        })
        void get().loadArchive(state.projectId)
        return
      }

      set({ goals: mergeGoal(state.goals, payload.goal) })
    })

    const offLog = window.api.on('goal.log', (entry) => {
      const existing = get().logs[entry.goalId]
      // Nur mitschreiben, wo schon ein Protokoll geladen ist — sonst entstünden Lücken.
      if (!existing) return
      if (existing.some((item) => item.id === entry.id)) return
      set({ logs: { ...get().logs, [entry.goalId]: [...existing, entry] } })
    })

    const offActivity = window.api.on('goal.activity', (payload) => {
      if (!payload.ticketId) return
      const state = get()
      // Nur für Vorhaben mitschreiben, die dieses Projekt zeigt.
      if (!state.goals.some((goal) => goal.id === payload.goalId)) return
      const forGoal = state.activity[payload.goalId] ?? {}
      set({
        activity: {
          ...state.activity,
          [payload.goalId]: {
            ...forGoal,
            [payload.ticketId]: {
              agentId: payload.agentId,
              tool: payload.tool,
              since: payload.since,
            },
          },
        },
      })
    })

    return () => {
      offChanged()
      offLog()
      offActivity()
    }
  },
}))

function sortLog(entries: GoalLogEntry[]): GoalLogEntry[] {
  return [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id)
}

export function useSelectedGoal(): Goal | null {
  const goals = useGoalStore((state) => state.goals)
  const selectedId = useGoalStore((state) => state.selectedId)
  return goals.find((goal) => goal.id === selectedId) ?? null
}
