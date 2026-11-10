import { check, getUpdateStatus, restartToInstall } from '../updater'
import type { DomainHandlers } from './registry'

export const updatesHandlers: DomainHandlers<'updates'> = {
  status: () => getUpdateStatus(),
  check: () => check(),
  restart: () => restartToInstall(),
}
