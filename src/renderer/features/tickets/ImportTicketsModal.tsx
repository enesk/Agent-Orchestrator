import { useEffect, useMemo, useState, type ChangeEvent } from 'react'
import type { ProjectAgent, Ticket } from '@shared/types'
import {
  dutyOf,
  isSupportedSchemaVersion,
  planTicketImport,
  replacedAssigneeCount,
  ticketImportFileSchema,
  type ImportTicketDuty,
  type PlannedTicket,
} from '@shared/ticketImport'
import { useT } from '../../i18n'
import { toErrorMessage } from '../../store/errorMessage'
import { useAgentStore } from '../../store/agentStore'
import { useTicketStore, type TicketImportResult } from '../../store/ticketStore'
import { Button, Modal, Select, Textarea, cn, type SelectOption } from '../../ui'
import { roleLabelKey } from '../agents/agentHelpers'
import {
  defaultChoice,
  readRememberedChoice,
  rememberChoice,
  reviewerCandidates,
  workerCandidates,
  type ImportAssignmentChoice,
} from './importAssignment'

interface Preview {
  created: number
  updated: number
  issues: string[]
  /** Die zusätzlich mitgeführten Ticketfelder — Namen, nicht nur eine Zahl. */
  carried: string[]
  guidelines: { title: string; sections: number; chars: number } | null
  /** Was sich nicht abbilden lässt. Wird ausdrücklich genannt, nicht verschwiegen. */
  unrepresented: string[]
  warnings: string[]
  /** Die geplanten Tickets selbst — Grundlage der Zuständigkeits-Vorschau. */
  planned: PlannedTicket[]
  /** Wie viele `assignee`-Angaben die Auswahl überschreibt. */
  replaced: number
}

const EMPTY: Omit<Preview, 'issues'> = {
  created: 0,
  updated: 0,
  carried: [],
  guidelines: null,
  unrepresented: [],
  warnings: [],
  planned: [],
  replaced: 0,
}

const UNASSIGNED = ''

export interface ImportTicketsModalProps {
  open: boolean
  projectId: string
  tickets: Ticket[]
  onClose: () => void
}

export function ImportTicketsModal({ open, projectId, tickets, onClose }: ImportTicketsModalProps) {
  const t = useT()
  const importJson = useTicketStore((state) => state.importJson)
  const agents = useAgentStore((state) => state.agents)

  const [json, setJson] = useState('')
  const [fileName, setFileName] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<TicketImportResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [choice, setChoice] = useState<ImportAssignmentChoice | null>(null)
  /** Korrekturen des Nutzers an der Erkennung, je `externalId`. */
  const [duties, setDuties] = useState<Record<string, ImportTicketDuty>>({})

  const workers = useMemo(() => workerCandidates(agents), [agents])
  const reviewers = useMemo(() => reviewerCandidates(agents), [agents])

  // Beim Öffnen die gemerkte Auswahl laden, sonst aus den Projektagenten vorbelegen.
  useEffect(() => {
    if (!open) return
    setChoice(readRememberedChoice(projectId, agents) ?? defaultChoice(agents))
  }, [open, projectId, agents])

  const active: ImportAssignmentChoice = choice ?? { workerAgentId: null, reviewerAgentId: null }

  function pick(patch: Partial<ImportAssignmentChoice>): void {
    const next = { ...active, ...patch }
    setChoice(next)
    rememberChoice(projectId, next)
  }

  const knownExternalIds = useMemo(
    () => new Set(tickets.map((ticket) => ticket.externalId).filter((id): id is string => !!id)),
    [tickets],
  )

  const preview = useMemo<Preview | null>(() => {
    if (!json.trim()) return null

    let parsed: unknown
    try {
      parsed = JSON.parse(json)
    } catch (caught) {
      return { ...EMPTY, issues: [`JSON: ${toErrorMessage(caught)}`] }
    }

    const checked = ticketImportFileSchema.safeParse(parsed)
    if (!checked.success) {
      return {
        ...EMPTY,
        issues: checked.error.issues.map(
          (issue) =>
            `${issue.path.length ? issue.path.join('.') : t('ticketImport.root')}: ${issue.message}`,
        ),
      }
    }

    const issues: string[] = []
    if (!isSupportedSchemaVersion(checked.data.meta.schema_version)) {
      issues.push(t('ticketImport.unsupportedVersion'))
    }
    if (checked.data.tickets.length === 0) {
      issues.push(t('ticketImport.noTickets'))
    }
    if (issues.length > 0) return { ...EMPTY, issues }

    // Dieselbe Planung wie im Hauptprozess — die Vorschau kann sich dadurch nicht irren.
    const plan = planTicketImport(checked.data, {
      existingExternalIds: [...knownExternalIds],
    })
    return {
      created: plan.tickets.filter((ticket) => ticket.isNew).length,
      updated: plan.tickets.filter((ticket) => !ticket.isNew).length,
      issues: [],
      carried: plan.carriedTicketFields,
      guidelines: plan.guidelines
        ? {
            title: plan.guidelines.title,
            sections: plan.guidelines.sectionKeys.length,
            chars: plan.guidelines.charCount,
          }
        : null,
      unrepresented: plan.unrepresented,
      warnings: plan.warnings,
      planned: plan.tickets,
      replaced: replacedAssigneeCount(plan),
    }
  }, [json, knownExternalIds, t])

  function reset(): void {
    setJson('')
    setFileName(null)
    setResult(null)
    setError(null)
    setRunning(false)
    setDuties({})
  }

  async function pickFile(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setFileName(file.name)
    setResult(null)
    setError(null)
    setDuties({})
    setJson(await file.text())
  }

  async function runImport(): Promise<void> {
    setRunning(true)
    setError(null)
    try {
      setResult(
        await importJson(projectId, json, {
          workerAgentId: active.workerAgentId,
          reviewerAgentId: active.reviewerAgentId,
          duties,
        }),
      )
    } catch (caught) {
      setError(toErrorMessage(caught))
    } finally {
      setRunning(false)
    }
  }

  const importable = !!preview && preview.issues.length === 0

  function agentOptions(candidates: readonly ProjectAgent[], noneLabel: string): SelectOption[] {
    return [
      { value: UNASSIGNED, label: noneLabel },
      ...candidates.map((agent) => ({
        value: agent.id,
        label: t('ticketImport.assign.agentOption', {
          name: agent.name,
          role: t(roleLabelKey(agent.role)),
        }),
      })),
    ]
  }

  function agentName(agentId: string | null): string {
    if (!agentId) return t('ticketImport.assign.unassigned')
    return agents.find((agent) => agent.id === agentId)?.name ?? t('ticketImport.assign.unassigned')
  }

  function dutyFor(planned: PlannedTicket): ImportTicketDuty {
    return dutyOf(planned, { ...active, duties })
  }

  return (
    <Modal
      open={open}
      title={t('ticketImport.title')}
      width="lg"
      onClose={() => {
        reset()
        onClose()
      }}
      footer={
        <>
          <Button
            onClick={() => {
              reset()
              onClose()
            }}
          >
            {result ? t('common.close') : t('common.cancel')}
          </Button>
          {!result && (
            <Button
              variant="primary"
              loading={running}
              disabled={!importable}
              onClick={() => void runImport()}
            >
              {t('ticketImport.run')}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <label className="inline-flex h-9 cursor-pointer items-center rounded-md border border-line bg-raised px-3 text-sm text-ink hover:bg-overlay">
            {t('ticketImport.pickFile')}
            <input
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(event) => void pickFile(event)}
            />
          </label>
          <span className="truncate text-xs text-ink-faint">
            {fileName ?? t('ticketImport.orPaste')}
          </span>
        </div>

        <Textarea
          label="JSON"
          rows={8}
          value={json}
          className="font-mono text-xs"
          placeholder='{ "meta": { "schema_version": "1.0.0" }, "tickets": [ … ] }'
          onChange={(event) => {
            setJson(event.target.value)
            setResult(null)
            setError(null)
            setDuties({})
          }}
        />

        {!result && (
          <div className="space-y-2 rounded-md border border-line bg-raised p-2">
            <p className="text-xs font-medium text-ink">{t('ticketImport.assign.heading')}</p>
            <div className="grid grid-cols-2 gap-2">
              <Select
                label={t('ticketImport.assign.worker')}
                value={active.workerAgentId ?? UNASSIGNED}
                options={agentOptions(workers, t('ticketImport.assign.unassigned'))}
                onChange={(event) => pick({ workerAgentId: event.target.value || null })}
              />
              <Select
                label={t('ticketImport.assign.reviewer')}
                value={active.reviewerAgentId ?? UNASSIGNED}
                options={agentOptions(reviewers, t('ticketImport.assign.reviewerNone'))}
                onChange={(event) => pick({ reviewerAgentId: event.target.value || null })}
              />
            </div>
            {agents.length === 0 && (
              <p className="text-[11px] text-warning">{t('ticketImport.assign.noAgents')}</p>
            )}
            {agents.length > 0 && reviewers.length === 0 && (
              <p className="text-[11px] text-warning">{t('ticketImport.assign.noReviewer')}</p>
            )}
            {importable && (
              <p className="text-[11px] text-ink-muted">
                {preview.replaced > 0
                  ? t('ticketImport.assign.replaces', { count: preview.replaced })
                  : t('ticketImport.assign.replacesNone')}
              </p>
            )}
          </div>
        )}

        {preview && preview.issues.length > 0 && (
          <div className="rounded-md border border-danger/40 bg-danger/10 p-2">
            <p className="mb-1 text-xs font-medium text-danger">{t('ticketImport.invalid')}</p>
            <ul className="space-y-0.5">
              {preview.issues.map((issue) => (
                <li key={issue} className="font-mono text-[11px] text-danger">
                  {issue}
                </li>
              ))}
            </ul>
          </div>
        )}

        {importable && !result && (
          <div className="space-y-2 rounded-md border border-line bg-raised p-2">
            <div>
              <p className="text-xs font-medium text-ink">
                {t('ticketImport.assign.planHeading')}
              </p>
              <p className="text-[11px] text-ink-faint">{t('ticketImport.assign.planHint')}</p>
            </div>
            <ul className="max-h-64 space-y-1 overflow-y-auto">
              {preview.planned.map((planned) => (
                <li
                  key={planned.externalId}
                  className="flex items-center gap-2 rounded-md border border-line bg-surface px-2 py-1.5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs text-ink">{planned.title}</p>
                    <p className="truncate font-mono text-[10px] text-ink-faint">
                      {planned.externalId}
                    </p>
                  </div>
                  {planned.isEpic ? (
                    <span className="shrink-0 text-[11px] text-ink-faint">
                      {t('ticketImport.assign.epicRow')}
                    </span>
                  ) : (
                    <>
                      <span className="w-28 shrink-0 truncate text-right text-[11px] text-ink-muted">
                        {agentName(
                          dutyFor(planned) === 'acceptance'
                            ? active.reviewerAgentId
                            : active.workerAgentId,
                        )}
                      </span>
                      <div className="flex shrink-0 overflow-hidden rounded-md border border-line">
                        {(['work', 'acceptance'] as const).map((duty) => (
                          <button
                            key={duty}
                            type="button"
                            className={cn(
                              'px-2 py-1 text-[11px] transition-colors',
                              dutyFor(planned) === duty
                                ? 'bg-accent-soft text-ink'
                                : 'text-ink-faint hover:bg-overlay',
                            )}
                            onClick={() =>
                              setDuties((current) => ({ ...current, [planned.externalId]: duty }))
                            }
                          >
                            {t(
                              duty === 'acceptance'
                                ? 'ticketImport.assign.dutyAcceptance'
                                : 'ticketImport.assign.dutyWork',
                            )}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {importable && !result && (
          <div className="space-y-1 rounded-md border border-line bg-raised px-2 py-1.5 text-xs text-ink-muted">
            <p>
              {t('ticketImport.preview', { created: preview.created, updated: preview.updated })}
            </p>
            <p>
              {preview.carried.length > 0
                ? t('ticketImport.carriedFields', {
                    count: preview.carried.length,
                    names: preview.carried.join(', '),
                  })
                : t('ticketImport.carriedNone')}
            </p>
            <p>
              {preview.guidelines
                ? t('ticketImport.guidelinesDoc', {
                    title: preview.guidelines.title,
                    sections: preview.guidelines.sections,
                    chars: preview.guidelines.chars,
                  })
                : t('ticketImport.guidelinesNone')}
            </p>
            {preview.unrepresented.length > 0 && (
              <p className="text-warning">
                {t('ticketImport.unrepresented', { names: preview.unrepresented.join(', ') })}
              </p>
            )}
            {preview.warnings.map((warning) => (
              <p key={warning} className="text-warning">
                {warning}
              </p>
            ))}
          </div>
        )}

        {error && (
          <p className="rounded-md border border-danger/40 bg-danger/10 px-2 py-1.5 text-xs text-danger">
            {error}
          </p>
        )}

        {result && (
          <div className="space-y-2 rounded-md border border-line bg-raised p-2">
            <p className="text-xs text-ink">
              {t('ticketImport.done', { created: result.created, updated: result.updated })}
            </p>
            {result.guidelines && (
              <p className="text-[11px] text-ink-muted">
                {t(
                  result.guidelines.created
                    ? 'ticketImport.guidelinesCreated'
                    : 'ticketImport.guidelinesUpdated',
                  {
                    title: result.guidelines.title,
                    sections: result.guidelines.sectionKeys.length,
                    chars: result.guidelines.charCount,
                  },
                )}
              </p>
            )}
            {result.unrepresented.length > 0 && (
              <p className="text-[11px] text-warning">
                {t('ticketImport.unrepresented', { names: result.unrepresented.join(', ') })}
              </p>
            )}
            {result.warnings.length > 0 && (
              <ul className="space-y-0.5">
                {result.warnings.map((warning) => (
                  <li key={warning} className="text-[11px] text-warning">
                    {warning}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
