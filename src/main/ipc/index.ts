import { agentsHandlers } from './agents'
import { appHandlers } from './app'
import { attachmentsHandlers } from './attachments'
import { chatHandlers } from './chat'
import { claudeHandlers } from './claude'
import { connectorHandlers } from './connector'
import { documentsHandlers } from './documents'
import { goalsHandlers } from './goals'
import { logsHandlers } from './logs'
import { mcpHandlers } from './mcp'
import { memoryHandlers } from './memory'
import { projectsHandlers } from './projects'
import { pushHandlers } from './push'
import { questionsHandlers } from './questions'
import { registerDomain } from './registry'
import { remoteHandlers } from './remote'
import { runsHandlers } from './runs'
import { settingsHandlers } from './settings'
import { skillsHandlers } from './skills'
import { ticketsHandlers } from './tickets'
import { updatesHandlers } from './updates'

export function registerIpcHandlers(): void {
  registerDomain('projects', projectsHandlers)
  registerDomain('agents', agentsHandlers)
  registerDomain('chat', chatHandlers)
  registerDomain('tickets', ticketsHandlers)
  registerDomain('documents', documentsHandlers)
  registerDomain('skills', skillsHandlers)
  registerDomain('mcp', mcpHandlers)
  registerDomain('memory', memoryHandlers)
  registerDomain('goals', goalsHandlers)
  registerDomain('settings', settingsHandlers)
  registerDomain('runs', runsHandlers)
  registerDomain('claude', claudeHandlers)
  registerDomain('logs', logsHandlers)
  registerDomain('app', appHandlers)
  registerDomain('attachments', attachmentsHandlers)
  registerDomain('remote', remoteHandlers)
  registerDomain('connector', connectorHandlers)
  registerDomain('push', pushHandlers)
  registerDomain('questions', questionsHandlers)
  registerDomain('updates', updatesHandlers)
}

export { emitEvent, observeEvents } from './events'
export { registerDomain } from './registry'
export type { DomainHandlers } from './registry'
