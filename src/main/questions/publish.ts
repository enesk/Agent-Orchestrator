import type { AgentQuestion } from '@shared/types'
import { countOpenQuestions } from '../db/repositories/questions'
import { emitEvent } from '../ipc/events'

/**
 * Das Ereignis, mit dem eine Zeile in der Oberfläche ankommt — für Rückfragen und Freigaben
 * dasselbe. Es steht in einem eigenen Modul, damit beide Dienste es benutzen können, ohne
 * sich gegenseitig zu importieren; der Push-Melder hängt ebenfalls daran.
 */
export function publishQuestion(
  question: AgentQuestion,
  action: 'created' | 'updated' | 'removed',
): void {
  emitEvent('question.changed', {
    questionId: question.id,
    projectId: question.projectId,
    question,
    action,
    openCount: countOpenQuestions(),
  })
}
