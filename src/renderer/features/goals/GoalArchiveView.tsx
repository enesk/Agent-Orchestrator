import { useEffect, useState } from 'react'
import type { ArchivedGoal, ProjectAgent } from '@shared/types'
import { useFormat, useT } from '../../i18n'
import { toErrorMessage } from '../../store/errorMessage'
import { useGoalStore } from '../../store/goalStore'
import { Badge, Button, EmptyState, Spinner, cn, useConfirm } from '../../ui'
import { ChevronDownIcon, ChevronRightIcon, GoalIcon } from '../../ui/icons'
import { categoryLabelKey, categoryOption, statusLabelKey } from '../tickets/ticketHelpers'
import { ArchivedTicketPanel } from './ArchivedTicketPanel'
import { goalStatusLabelKey, goalStatusTone } from './goalHelpers'

export interface GoalArchiveViewProps {
  projectId: string
  projectName: string
  agents: ProjectAgent[]
}

/**
 * Das Archiv: abgeschlossene Vorhaben, die das Ticketboard nicht mehr füllen, hier aber
 * vollständig lesbar bleiben — bis der Nutzer sie löscht. Nur lesen: Wer wieder arbeiten
 * will, stellt das Vorhaben wieder her.
 */
export function GoalArchiveView({ projectId, projectName, agents }: GoalArchiveViewProps) {
  const t = useT()
  const format = useFormat()

  const archived = useGoalStore((state) => state.archived)
  const archivedTickets = useGoalStore((state) => state.archivedTickets)
  const loading = useGoalStore((state) => state.archiveLoading)
  const storeError = useGoalStore((state) => state.archiveError)
  const loadArchive = useGoalStore((state) => state.loadArchive)
  const loadArchivedTickets = useGoalStore((state) => state.loadArchivedTickets)
  const unarchive = useGoalStore((state) => state.unarchive)
  const purge = useGoalStore((state) => state.purge)

  const [expandedId, setExpandedId] = useState<number | null>(null)
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const { confirm, dialog } = useConfirm()

  useEffect(() => {
    void loadArchive(projectId)
  }, [projectId, loadArchive])

  function toggle(goalId: number): void {
    const next = expandedId === goalId ? null : goalId
    setExpandedId(next)
    setSelectedTicketId(null)
    if (next !== null) void loadArchivedTickets(next)
  }

  async function run(goalId: number, action: () => Promise<unknown>): Promise<void> {
    setBusyId(goalId)
    setActionError(null)
    try {
      await action()
    } catch (caught) {
      setActionError(toErrorMessage(caught))
    } finally {
      setBusyId(null)
    }
  }

  async function restore(entry: ArchivedGoal): Promise<void> {
    await run(entry.goal.id, async () => {
      await unarchive(entry.goal.id)
      if (expandedId === entry.goal.id) {
        setExpandedId(null)
        setSelectedTicketId(null)
      }
    })
  }

  async function remove(entry: ArchivedGoal): Promise<void> {
    const confirmed = await confirm({
      title: t('goals.archive.purge.title'),
      // Der Dialog nennt, was genau verschwindet — Tickets, Kommentare und Dateien.
      message: t('goals.archive.purge.message', {
        title: entry.goal.title,
        tickets: entry.ticketCount,
        comments: entry.commentCount,
        attachments: entry.attachmentCount,
      }),
      confirmLabel: t('goals.archive.purge.confirm'),
      danger: true,
    })
    if (!confirmed) return
    await run(entry.goal.id, async () => {
      await purge(entry.goal.id)
      if (expandedId === entry.goal.id) {
        setExpandedId(null)
        setSelectedTicketId(null)
      }
    })
  }

  const expandedTickets = expandedId === null ? [] : (archivedTickets[expandedId] ?? [])

  if (archived.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {(storeError || actionError) && <ErrorLine message={actionError ?? storeError} />}
        {loading ? (
          <div className="flex flex-1 items-center justify-center">
            <Spinner />
          </div>
        ) : (
          <EmptyState
            title={t('goals.archive.empty.title')}
            description={t('goals.archive.empty.description')}
            icon={<GoalIcon />}
          />
        )}
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="shrink-0 border-b border-line px-4 py-2 text-[11px] text-ink-faint">
          {t('goals.archive.hint', { count: archived.length })}
        </p>

        {(storeError || actionError) && <ErrorLine message={actionError ?? storeError} />}

        <ul className="min-h-0 flex-1 divide-y divide-line overflow-auto">
          {archived.map((entry) => {
            const open = expandedId === entry.goal.id
            const busy = busyId === entry.goal.id
            const tickets = archivedTickets[entry.goal.id]
            return (
              <li key={entry.goal.id}>
                <div className="flex items-start gap-2 px-3 py-2.5">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => toggle(entry.goal.id)}
                    className="mt-0.5 shrink-0 rounded text-ink-muted transition-colors hover:text-ink"
                    aria-label={
                      open ? t('goals.archive.collapse') : t('goals.archive.expand')
                    }
                  >
                    {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
                  </button>

                  <button
                    type="button"
                    onClick={() => toggle(entry.goal.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
                        {entry.goal.title}
                      </span>
                      <Badge tone={goalStatusTone(entry.goal.status)}>
                        {t(goalStatusLabelKey(entry.goal.status))}
                      </Badge>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-ink-faint">
                      <span>{projectName}</span>
                      <span>
                        {t('goals.archive.completedAt', {
                          date: format.dateTime(
                            entry.goal.completedAt ?? entry.goal.archivedAt ?? entry.goal.updatedAt,
                          ),
                        })}
                      </span>
                      <span>
                        {t('goals.archive.tickets', {
                          done: entry.doneCount,
                          total: entry.ticketCount,
                        })}
                      </span>
                      {entry.openCount > 0 && (
                        <span className="text-warning">
                          {t('goals.archive.openTickets', { count: entry.openCount })}
                        </span>
                      )}
                      {entry.attachmentCount > 0 && (
                        <span>
                          {t('goals.archive.attachments', { count: entry.attachmentCount })}
                        </span>
                      )}
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {busy && <Spinner size={14} />}
                    <Button size="sm" disabled={busy} onClick={() => void restore(entry)}>
                      {t('goals.archive.restore')}
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={busy}
                      onClick={() => void remove(entry)}
                    >
                      {t('common.delete')}
                    </Button>
                  </div>
                </div>

                {open && (
                  <div className="border-t border-line bg-base px-3 py-2">
                    {tickets === undefined ? (
                      <Spinner size={14} />
                    ) : tickets.length === 0 ? (
                      <p className="text-xs text-ink-faint">{t('goals.archive.noTickets')}</p>
                    ) : (
                      <ul className="space-y-1">
                        {tickets.map((ticket) => (
                          <li key={ticket.id}>
                            <button
                              type="button"
                              onClick={() => setSelectedTicketId(ticket.id)}
                              className={cn(
                                'flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left transition-colors',
                                ticket.id === selectedTicketId
                                  ? 'border-accent bg-accent-soft/40'
                                  : 'border-line bg-surface hover:border-line-strong',
                              )}
                            >
                              <span className="shrink-0 font-mono text-[11px] text-ink-faint">
                                #{ticket.number}
                              </span>
                              <span className="min-w-0 flex-1 truncate text-xs text-ink">
                                {ticket.title}
                              </span>
                              <Badge color={categoryOption(ticket.category).color}>
                                {t(categoryLabelKey(ticket.category))}
                              </Badge>
                              <Badge tone={ticket.status === 'done' ? 'success' : 'neutral'}>
                                {t(statusLabelKey(ticket.status))}
                              </Badge>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      </div>

      {selectedTicketId && (
        <ArchivedTicketPanel
          ticketId={selectedTicketId}
          siblings={expandedTickets}
          agents={agents}
          onClose={() => setSelectedTicketId(null)}
        />
      )}
      {dialog}
    </div>
  )
}

function ErrorLine({ message }: { message: string | null }) {
  if (!message) return null
  return (
    <p className="shrink-0 border-b border-danger/30 bg-danger/10 px-3 py-1.5 text-xs text-danger">
      {message}
    </p>
  )
}
