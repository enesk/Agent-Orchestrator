import { app } from 'electron'
import { autoUpdater, type UpdateInfo } from 'electron-updater'
import { listActiveGoals } from '../db/repositories/goals'
import { emitEvent } from '../ipc/events'
import { listActiveRuns } from '../runs'
import { describeError, scopedLogger } from '../Logger'
import type { UpdateState, UpdateStatus } from '@shared/types'

const log = scopedLogger('updater')

/**
 * Erster Blick kurz nach dem Start — nicht sofort: der Start soll dem Fenster gehören, nicht
 * einem Netzwerkaufruf.
 */
const FIRST_CHECK_DELAY_MS = 20_000

/** Danach einmal alle sechs Stunden. Die App läuft tagelang, das genügt. */
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

interface MutableStatus {
  state: UpdateState
  availableVersion: string | null
  downloadPercent: number | null
  lastCheckedAt: string | null
  error: string | null
}

const status: MutableStatus = {
  state: 'idle',
  availableVersion: null,
  downloadPercent: null,
  lastCheckedAt: null,
  error: null,
}

let timer: NodeJS.Timeout | null = null
let started = false

/**
 * Aktualisierungen gibt es nur in der gepackten App. Im Entwicklungsbetrieb fehlt die
 * `app-update.yml`, und ein `--resume` auf ein Release wäre dort auch sinnlos.
 */
function supported(): boolean {
  return app.isPackaged
}

/**
 * Wie viele Agenten gerade arbeiten. Zählt die laufenden CLI-Aufrufe **und** die Vorhaben,
 * die zwischen zwei Phasen stecken — ein Vorhaben ohne gerade laufenden Prozess ist trotzdem
 * Arbeit, die ein Neustart zerreißen würde.
 */
export function busyCount(): number {
  let goals = 0
  try {
    goals = listActiveGoals().length
  } catch (error) {
    // Vor dem Öffnen der Datenbank gefragt: dann zählen nur die Läufe.
    log.debug('Aktive Vorhaben nicht lesbar', describeError(error))
  }
  return listActiveRuns().length + goals
}

export function getUpdateStatus(): UpdateStatus {
  return {
    supported: supported(),
    state: supported() ? status.state : 'unsupported',
    currentVersion: app.getVersion(),
    availableVersion: status.availableVersion,
    downloadPercent: status.downloadPercent,
    lastCheckedAt: status.lastCheckedAt,
    error: status.error,
    busyCount: busyCount(),
  }
}

function publish(): void {
  emitEvent('update.changed', getUpdateStatus())
}

function setState(state: UpdateState, patch: Partial<MutableStatus> = {}): void {
  status.state = state
  Object.assign(status, patch)
  publish()
}

/**
 * Hängt die Aktualisierung ein. Zwei Festlegungen stehen hier und werden nirgends
 * aufgeweicht:
 *
 * - `autoDownload` ist an: die neue Version liegt fertig bereit, bevor jemand danach fragt.
 * - `autoInstallOnAppQuit` ist an, und **nichts** in dieser App ruft `quitAndInstall` von
 *   sich aus auf. Eine Aktualisierung kann also keinen laufenden Agenten abschneiden; sie
 *   greift beim nächsten Beenden, das Enes selbst auslöst.
 */
export function initUpdater(): void {
  if (started) return
  started = true

  if (!supported()) {
    log.info('Aktualisierung ruht: die App läuft nicht gepackt')
    return
  }

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  // Vorabversionen bleiben außen vor, solange die laufende Version keine ist.
  autoUpdater.allowPrerelease = false
  autoUpdater.logger = {
    info: (message: unknown) => log.info(String(message)),
    warn: (message: unknown) => log.warn(String(message)),
    error: (message: unknown) => log.error(String(message)),
    debug: (message: unknown) => log.debug(String(message)),
  }

  autoUpdater.on('checking-for-update', () => setState('checking'))

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    log.info(`Neue Version ${info.version} gefunden, Download läuft`)
    setState('downloading', {
      availableVersion: info.version,
      downloadPercent: 0,
      error: null,
      lastCheckedAt: new Date().toISOString(),
    })
  })

  autoUpdater.on('update-not-available', () => {
    setState('idle', {
      availableVersion: null,
      downloadPercent: null,
      error: null,
      lastCheckedAt: new Date().toISOString(),
    })
  })

  autoUpdater.on('download-progress', ({ percent }: { percent: number }) => {
    setState('downloading', { downloadPercent: Math.round(percent) })
  })

  autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
    log.info(`Version ${info.version} liegt bereit und wird beim nächsten Beenden eingespielt`)
    setState('ready', { availableVersion: info.version, downloadPercent: 100, error: null })
  })

  autoUpdater.on('error', (error: Error) => {
    // Kein Netz, kein Release, kein Problem: die App arbeitet weiter, der Fehler steht
    // nur in den Einstellungen.
    log.warn('Die Suche nach Aktualisierungen ist fehlgeschlagen', describeError(error))
    setState('error', { error: error.message, lastCheckedAt: new Date().toISOString() })
  })

  timer = setTimeout(() => {
    void check()
    timer = setInterval(() => void check(), CHECK_INTERVAL_MS)
  }, FIRST_CHECK_DELAY_MS)
}

export function stopUpdater(): void {
  if (timer) {
    clearTimeout(timer)
    clearInterval(timer)
    timer = null
  }
}

/**
 * Sucht nach einer Aktualisierung. Ein bereits fertiger Download wird nicht noch einmal
 * angestoßen — sonst würde der Knopf in den Einstellungen die Datei erneut ziehen.
 */
export async function check(): Promise<UpdateStatus> {
  if (!supported()) return getUpdateStatus()
  if (status.state === 'ready' || status.state === 'downloading') return getUpdateStatus()

  try {
    await autoUpdater.checkForUpdates()
  } catch (error) {
    setState('error', {
      error: error instanceof Error ? error.message : String(error),
      lastCheckedAt: new Date().toISOString(),
    })
  }
  return getUpdateStatus()
}

/**
 * Neustart mit der neuen Version — nur auf Knopfdruck und nur, wenn gerade niemand arbeitet.
 * Die zweite Bedingung ist der eigentliche Punkt: ein Agentenlauf, der mitten in einem Ticket
 * abgeschnitten wird, kostet mehr als ein paar Stunden alte Version.
 */
export function restartToInstall(): { ok: boolean; busyCount: number } {
  const busy = busyCount()
  if (!supported() || status.state !== 'ready' || busy > 0) {
    return { ok: false, busyCount: busy }
  }

  log.info('Neustart zum Einspielen der neuen Version')
  // `isSilent: false` zeigt den Installationsfortschritt; `isForceRunAfter` startet die App
  // danach wieder — ohne das bliebe sie nach dem Einspielen aus.
  setImmediate(() => autoUpdater.quitAndInstall(false, true))
  return { ok: true, busyCount: 0 }
}
