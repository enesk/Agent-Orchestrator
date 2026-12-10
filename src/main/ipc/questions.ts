import * as questions from '../questions'
import type { DomainHandlers } from './registry'

export const questionsHandlers: DomainHandlers<'questions'> = {
  // Ohne `status` nur die offenen: das ist der Fall, für den es die Ansicht gibt.
  list: ({ projectId, status, limit }) =>
    questions.list({ projectId, status: status === undefined ? 'open' : status, limit }),
  openCount: ({ projectId }) => ({ count: questions.openCount(projectId) }),
  answer: ({ id, answer }) => questions.answer(id, answer),
  discard: ({ id }) => questions.discard(id),
  // Die Entscheidung über eine Freigabe. Sie kommt entweder aus dem Fenster oder über die
  // Fernzugriff-Brücke hinter Cloudflare Access — der Konnektor erreicht IPC nicht.
  decide: ({ id, decision }) => questions.decide(id, decision),
}
