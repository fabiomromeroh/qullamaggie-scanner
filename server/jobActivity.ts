/**
 * Cross-job flags that must not import the jobs themselves.
 * premarket.ts reads these so it does not import breadthJob.ts
 * (that import cycle runs through the Yahoo client and the market proxy).
 */

let breadthRunning = false

export function setBreadthJobRunning(active: boolean): void {
  breadthRunning = active
}

export function isBreadthJobRunning(): boolean {
  return breadthRunning
}
