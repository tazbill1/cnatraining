// The one rule for when a role-play can be scored. Imported by the
// evaluate-session function (the real guard) and re-exported to the app
// through src/lib/sessionRules.ts so both always agree.
export const MIN_SALESPERSON_TURNS = 3;

export const TOO_SHORT_MESSAGE =
  `Have at least ${MIN_SALESPERSON_TURNS} exchanges with the customer before ending the session.`;

/** Salesperson turns = messages the rep sent (role "user") with real text. */
export function countSalespersonTurns(messages: unknown): number {
  if (!Array.isArray(messages)) return 0;
  return messages.filter((m) =>
    !!m && typeof m === "object" && (m as { role?: unknown }).role === "user" &&
    typeof (m as { content?: unknown }).content === "string" && (m as { content: string }).content.trim().length > 0
  ).length;
}

export function turnsRemaining(messages: unknown): number {
  return Math.max(0, MIN_SALESPERSON_TURNS - countSalespersonTurns(messages));
}

export function canScoreSession(messages: unknown): boolean {
  return turnsRemaining(messages) === 0;
}
