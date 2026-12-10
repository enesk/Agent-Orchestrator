import { useEffect, useState } from 'react'
import type { ProjectAgent, Ticket, TicketDetail } from '@shared/types'
import { useFormat, useT } from '../../i18n'
import { toErrorMessage } from '../../store/errorMessage'
import { Badge, Button, EmptyState, IconButton, Markdown, Spinner } from '../../ui'
import { CloseIcon } from '../../ui/icons'
import { AttachmentList } from '../attachments'
import { categoryLabelKey, categoryOption, statusLabelKey } from '../tickets/ticketHelpers'

export interface ArchivedTicketPanelProps {
  ticketId: string
  /** Die Tickets desselben Vorhabens — für die Nummern der Abhängigkeiten. */
  siblings: Ticket[]
  agents: ProjectAgent[]
  onClose: () => void
}

/**
 * Ein Ticket aus dem Archiv: dieselben Angaben wie im Board — Beschreibung, Kommentare,
 * Anhänge, Abhängigkeiten —, aber nur zum Lesen. Im Archiv wird nichts mehr bearbeitet;
 * wer daran arbeiten will, stellt das Vorhaben wieder her.
 *
 * Der Datensatz wird hier geladen und nicht im Ticket-Store gehalten: Der Store ist der
 * Zustand des Boards, und auf dem Board gibt es dieses Ticket nicht mehr.
 */
export function ArchivedTicketPanel({
  ticketId,
  siblings,
  agents,
  onClose,
}: ArchivedTicketPanelProps) {
  const t = useT()
  const format = useFormat()

  const [detail, setDetail] = useState<TicketDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    setLoading(true)
    setError(null)
    setDetail(null)
    window.api.tickets
      .get({ id: ticketId })
      .then((loaded) => {
        if (!current) return
        setDetail(loaded)
        setLoading(false)
      })
      .catch((caught: unknown) => {
        if (!current) return
        setError(toErrorMessage(caught))
        setLoading(false)
      })
    return () => {
      current = false
    }
  }, [ticketId])

  const agent = detail?.assignedAgentId
    ? (agents.find((entry) => entry.id === detail.assignedAgentId) ?? null)
    : null

  return (
    <aside className="flex w-[380px] shrink-0 flex-col border-l border-line bg-surface">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="font-mono text-[11px] text-ink-faint">
          {detail ? `#${detail.number}` : '—'}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
          {detail?.title ?? t('goals.archive.ticket.loading')}
        </span>
        <Badge tone="neutral">{t('goals.archive.readOnly')}</Badge>
        <IconButton label={t('common.close')} icon={<CloseIcon />} onClick={onClose} />
      </header>

      {loading && (
        <div className="flex flex-1 items-center justify-center">
          <Spinner />
        </div>
      )}

      {!loading && (error || !detail) && (
        <EmptyState
          title={t('goals.archive.ticket.unavailable.title')}
          description={error ?? t('goals.archive.ticket.unavailable.description')}
          action={
            <Button size="sm" onClick={onClose}>
              {t('common.close')}
            </Button>
          }
        />
      )}

      {!loading && detail && (
        <div className="min-h-0 flex-1 space-y-4 overflow-auto px-3 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge color={categoryOption(detail.category).color}>
              {t(categoryLabelKey(detail.category))}
            </Badge>
            <Badge tone={detail.status === 'done' ? 'success' : 'neutral'}>
              {t(statusLabelKey(detail.status))}
            </Badge>
            {agent ? (
              <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: agent.color }}
                />
                {agent.name}
              </span>
            ) : (
              <span className="text-[11px] text-ink-faint">{t('ticket.card.unassigned')}</span>
            )}
            <span className="text-[11px] text-ink-faint">{format.dateTime(detail.updatedAt)}</span>
          </div>

          <section>
            <h3 className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-faint">
              {t('goals.archive.ticket.description')}
            </h3>
            {detail.description ? (
              <Markdown content={detail.description} />
            ) : (
              <p className="text-xs text-ink-faint">{t('goals.archive.ticket.noDescription')}</p>
            )}
          </section>

          {(detail.attachments.length > 0 || detail.inheritedAttachments.length > 0) && (
            <section>
              <h3 className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-faint">
                {t('goals.archive.ticket.attachments')}
              </h3>
              <AttachmentList attachments={detail.attachments} imagePreview="tile" />
              {detail.inheritedAttachments.length > 0 && (
                <>
                  <p className="mb-1.5 mt-2 text-[11px] text-ink-faint">
                    {t('goals.archive.ticket.inherited')}
                  </p>
                  <AttachmentList attachments={detail.inheritedAttachments} imagePreview="tile" />
                </>
              )}
            </section>
          )}

          {detail.dependencies.length > 0 && (
            <section>
              <h3 className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-faint">
                {t('goals.archive.ticket.dependencies')}
              </h3>
              <ul className="space-y-1">
                {detail.dependencies.map((dependencyId) => {
                  const sibling = siblings.find((entry) => entry.id === dependencyId)
                  return (
                    <li key={dependencyId} className="text-xs text-ink-muted">
                      {sibling
                        ? `#${sibling.number} ${sibling.title}`
                        : t('goals.archive.ticket.unknownDependency')}
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          <section>
            <h3 className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-faint">
              {t('goals.archive.ticket.comments', { count: detail.comments.length })}
            </h3>
            {detail.comments.length === 0 ? (
              <p className="text-xs text-ink-faint">{t('goals.archive.ticket.noComments')}</p>
            ) : (
              <ul className="space-y-2">
                {detail.comments.map((comment) => {
                  const author = comment.agentId
                    ? (agents.find((entry) => entry.id === comment.agentId) ?? null)
                    : null
                  return (
                    <li
                      key={comment.id}
                      className="rounded-md border border-line bg-base px-2 py-1.5"
                    >
                      <div className="mb-1 flex items-center gap-2 text-[11px]">
                        <span
                          className="font-medium"
                          style={author ? { color: author.color } : undefined}
                        >
                          {author?.name ?? t('goals.archive.ticket.authorUser')}
                        </span>
                        <span className="text-ink-faint">{format.dateTime(comment.createdAt)}</span>
                      </div>
                      <Markdown content={comment.content} />
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </div>
      )}
    </aside>
  )
}
