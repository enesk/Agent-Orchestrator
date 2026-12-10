import { getStatus, renewSecret } from '../connector'
import type { DomainHandlers } from './registry'

export const connectorHandlers: DomainHandlers<'connector'> = {
  status: () => getStatus(),
  renewSecret: () => renewSecret(),
}
