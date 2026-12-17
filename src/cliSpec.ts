import type { Name } from './adapters.ts'
export interface CliCandidate {
  name: string
  path: string
  category: 'AI 助手'
  displayName?: string
  source: string
  version?: string
  agent?: Name
  packageName?: string
}
export type CliReport = { ok: boolean; at: number; text: string }
export interface CliEntry extends CliCandidate {
  id: string
  favorite: boolean
  hidden: boolean
  custom: boolean
  available: boolean
  // Only a ready, registered entry has chat. Do not infer from the file name.
  agent?: Name
  // Some app launchers and shell shims are view-only.
  executable: boolean
  autoConnect?: boolean
  check?: CliReport
}
export type CliCatalog = { entries: CliEntry[]; scannedAt: number; demo: boolean }
export type CliAction =
  // All except cliHelp and cliTerminal return the updated CliCatalog.
  | { op: 'cliList' | 'cliScan' }
  | { op: 'cliAdd' } // native file picker; cancellation returns unchanged catalog
  | { op: 'cliFavorite' | 'cliHide' | 'cliAuto'; id: string; value: boolean }
  | { op: 'cliRemove' | 'cliCheck'; id: string }
  | { op: 'cliHelp'; id: string } // returns CliReport
  | { op: 'cliTerminal'; id: string; cwd: string } // returns true
