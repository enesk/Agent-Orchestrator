import { create } from 'zustand'
import type { UpdateStatus } from '@shared/types'
import { toErrorMessage } from './errorMessage'

interface UpdateState {
  status: UpdateStatus | null
  checking: boolean
  error: string | null

  /** Einmal der Anfangsstand; alles danach kommt über `subscribe`. */
  load: () => Promise<void>
  subscribe: () => () => void
  /** Suche auf Knopfdruck. Der neue Stand kommt über das Ereignis zurück. */
  check: () => Promise<void>
  /** Neustart mit der neuen Version. Lehnt der Main-Prozess ab, bleibt alles stehen. */
  restart: () => Promise<void>
}

export const useUpdateStore = create<UpdateState>((set) => ({
  status: null,
  checking: false,
  error: null,

  load: async () => {
    try {
      set({ status: await window.api.updates.status(), error: null })
    } catch (error) {
      set({ error: toErrorMessage(error) })
    }
  },

  subscribe: () => window.api.on('update.changed', (status) => set({ status })),

  check: async () => {
    set({ checking: true, error: null })
    try {
      set({ status: await window.api.updates.check() })
    } catch (error) {
      set({ error: toErrorMessage(error) })
    } finally {
      set({ checking: false })
    }
  },

  restart: async () => {
    try {
      const result = await window.api.updates.restart()
      // Abgelehnt heißt: in der Zwischenzeit hat ein Agent angefangen. Der frische Stand
      // zeigt den Hinweis dann von selbst.
      if (!result.ok) set({ status: await window.api.updates.status() })
    } catch (error) {
      set({ error: toErrorMessage(error) })
    }
  },
}))
