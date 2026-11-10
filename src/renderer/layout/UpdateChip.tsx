import { useT } from '../i18n'
import { useUiStore } from '../store/uiStore'
import { useUpdateStore } from '../store/updateStore'
import { Badge } from '../ui'

/**
 * Zurückhaltend mit Absicht: nur wenn eine Version fertig bereitliegt, und nur als Hinweis.
 * Der Neustart selbst steht in den Einstellungen — hier drängt nichts.
 */
export function UpdateChip() {
  const t = useT()
  const status = useUpdateStore((state) => state.status)
  const setActiveSection = useUiStore((state) => state.setActiveSection)

  if (!status || status.state !== 'ready') return null

  return (
    <button
      type="button"
      className="transition-opacity hover:opacity-80"
      title={t('topBar.updateReadyTitle', { version: status.availableVersion ?? '' })}
      onClick={() => setActiveSection('settings')}
    >
      <Badge tone="success">{t('topBar.updateReady')}</Badge>
    </button>
  )
}
