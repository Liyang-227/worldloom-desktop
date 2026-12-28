export type WorkspaceErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_PATH'
  | 'OUTSIDE_ROOT'
  | 'NOT_FOUND'
  | 'NOT_A_FILE'
  | 'NOT_A_DIRECTORY'
  | 'ALREADY_EXISTS'
  | 'UNSUPPORTED_TYPE'
  | 'TOO_LARGE'
  | 'IO_ERROR'

/** Error with a stable code so callers (e.g. the agent's propose_file) can tell missing files apart. */
export class WorkspaceError extends Error {
  readonly code: WorkspaceErrorCode

  constructor(message: string, code: WorkspaceErrorCode) {
    super(message)
    this.name = 'WorkspaceError'
    this.code = code
  }
}
