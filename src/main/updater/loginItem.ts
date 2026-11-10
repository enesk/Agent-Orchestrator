import { app } from 'electron'
import { getSettings } from '../app/settings'
import { scopedLogger } from '../Logger'

const log = scopedLogger('updater.loginItem')

/**
 * Start bei der Anmeldung. Standardmäßig aus — eine App, die sich ungefragt in den Autostart
 * schreibt, ist eine Zumutung.
 *
 * Nur in der gepackten App: im Entwicklungsbetrieb zeigte der Eintrag auf die
 * Electron-Hülle im `node_modules`, und die startet ohne `electron-vite` ins Leere.
 */
export function applyLoginItem(enabled = getSettings().openAtLogin): void {
  if (!app.isPackaged) return

  try {
    // Nur `openAtLogin`: `openAsHidden` kennt Electron 44 nicht mehr, und ein Fenster beim
    // Anmelden ist ohnehin das, was man erwartet.
    app.setLoginItemSettings({ openAtLogin: enabled })
    log.info(enabled ? 'Start bei der Anmeldung ist an' : 'Start bei der Anmeldung ist aus')
  } catch (error) {
    log.warn('Der Autostart-Eintrag konnte nicht gesetzt werden', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** Was das System tatsächlich meldet — der gespeicherte Wert kann daneben liegen. */
export function loginItemEnabled(): boolean {
  if (!app.isPackaged) return getSettings().openAtLogin
  try {
    return app.getLoginItemSettings().openAtLogin
  } catch {
    return getSettings().openAtLogin
  }
}
