/** Plain count for an expanded Market Pulse member list. Scanner filters are not applied. */
export function memberCountLabel(count: number): string {
  return count === 1 ? '1 member' : `${count} members`
}
