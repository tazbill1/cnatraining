export interface InvitePerson {
  firstName: string;
  lastName: string;
  email: string;
}

export interface ParsedInviteList {
  people: InvitePerson[];
  /** Rows that had an email address but no first and last name. */
  missingNames: string[];
}

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const clean = (value: unknown) => String(value ?? "").trim().replace(/\s+/g, " ");

/**
 * Reads rows of a people list (first name, last name, anything else, email).
 * The email may sit in any column; the first two other cells are the name.
 * Header rows and blank rows have no email address and are skipped.
 */
export function parseInviteRows(rows: unknown[][]): ParsedInviteList {
  const people: InvitePerson[] = [];
  const missingNames: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const cells = row.map(clean).filter(Boolean);
    const email = cells.find((cell) => EMAIL.test(cell))?.toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    const [firstName, lastName] = cells.filter((cell) => !EMAIL.test(cell));
    if (!firstName || !lastName) {
      missingNames.push(email);
      continue;
    }
    people.push({ firstName: firstName.slice(0, 60), lastName: lastName.slice(0, 60), email });
  }
  return { people, missingNames };
}

/** Reads a pasted list or CSV text: one person per line, cells split by tab, comma or semicolon. */
export function parseInviteText(text: string): ParsedInviteList {
  const rows = text.split(/\r?\n/).map((line) => {
    const cells = line.split(/[\t,;]/).map((cell) => cell.replace(/^\s*"|"\s*$/g, ""));
    return cells.length > 1 ? cells : line.trim().split(/\s+/);
  });
  return parseInviteRows(rows);
}

/** Splits a list into people who still need an invite and those already invited or joined. */
export function splitAlreadyInvited(people: InvitePerson[], invitedEmails: string[]) {
  const invited = new Set(invitedEmails.map((email) => email.trim().toLowerCase()));
  return {
    toInvite: people.filter((person) => !invited.has(person.email)),
    alreadyInvited: people.filter((person) => invited.has(person.email)),
  };
}
