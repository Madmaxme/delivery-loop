export type RankedTicket = {
  identifier: string;
  priority?: number;
  blockedBy: readonly { identifier: string }[];
};

export function compareIssueIdentifiers(a: string, b: string): number {
  const na = parseInt(a.replace(/^[A-Za-z][A-Za-z0-9]*-/i, ""), 10);
  const nb = parseInt(b.replace(/^[A-Za-z][A-Za-z0-9]*-/i, ""), 10);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return a.toUpperCase().localeCompare(b.toUpperCase());
}

/** Urgent 1 through Low 4. None, and any other value, sorts after Low. */
export function priorityRank(priority: number | undefined): number {
  if (priority === 1 || priority === 2 || priority === 3 || priority === 4) return priority;
  return 5;
}

/**
 * A blocker in this set inherits the strongest rank of the tickets in the
 * same set that are waiting on it. A blocker outside the set is ignored.
 */
export function effectiveIntakeRanks(tickets: readonly RankedTicket[]): Map<string, number> {
  const byId = new Map(tickets.map((ticket) => [ticket.identifier.trim().toUpperCase(), ticket]));
  const dependents = new Map<string, string[]>();
  for (const ticket of tickets) {
    const id = ticket.identifier.trim().toUpperCase();
    for (const blocker of ticket.blockedBy) {
      const blockerId = blocker.identifier.trim().toUpperCase();
      if (!byId.has(blockerId)) continue;
      const list = dependents.get(blockerId) ?? [];
      list.push(id);
      dependents.set(blockerId, list);
    }
  }
  const ranks = new Map<string, number>();
  const visiting = new Set<string>();
  const rankOf = (id: string): number => {
    const cached = ranks.get(id);
    if (cached !== undefined) return cached;
    const ticket = byId.get(id);
    if (!ticket) return 5;
    if (visiting.has(id)) return priorityRank(ticket.priority);
    visiting.add(id);
    let rank = priorityRank(ticket.priority);
    for (const dependent of dependents.get(id) ?? []) {
      rank = Math.min(rank, rankOf(dependent));
    }
    visiting.delete(id);
    ranks.set(id, rank);
    return rank;
  };
  for (const id of byId.keys()) rankOf(id);
  return ranks;
}

export function compareIntakeOrder(left: RankedTicket, right: RankedTicket, ranks: Map<string, number>): number {
  const leftRank = ranks.get(left.identifier.trim().toUpperCase()) ?? priorityRank(left.priority);
  const rightRank = ranks.get(right.identifier.trim().toUpperCase()) ?? priorityRank(right.priority);
  if (leftRank !== rightRank) return leftRank - rightRank;
  return compareIssueIdentifiers(left.identifier, right.identifier);
}

export function sortIntakeTickets<T extends RankedTicket>(tickets: readonly T[]): T[] {
  const ranks = effectiveIntakeRanks(tickets);
  return [...tickets].sort((left, right) => compareIntakeOrder(left, right, ranks));
}
