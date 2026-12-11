export const SCAN_SNAPSHOT_MAX_BYTES: number

export interface WatchlistKv {
  get(key: string, type?: string): Promise<unknown>
  put(key: string, value: string): Promise<void>
}

export interface WatchlistWorkerEnv {
  SYNC_TOKEN?: string
  WATCHLIST?: WatchlistKv
}

declare const worker: {
  fetch(request: Request, env: WatchlistWorkerEnv): Promise<Response>
}

export default worker
