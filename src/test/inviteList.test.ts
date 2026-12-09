import { describe, it, expect } from "vitest";
import { parseInviteRows, parseInviteText, splitAlreadyInvited } from "@/lib/inviteList";

describe("invite list", () => {
  it("reads first name, last name and email from a spreadsheet and skips the header", () => {
    const { people, missingNames } = parseInviteRows([
      ["First Name", "Last Name", "Title", "Email Address"],
      ["Andrew", "Boss", "Sales Associate - Exempt", "ABoss@themyautogroup.com"],
      [null, null, null, null],
      ["Andrew", "Boss", "Duplicate", "aboss@themyautogroup.com"],
    ]);
    expect(people).toEqual([{ firstName: "Andrew", lastName: "Boss", email: "aboss@themyautogroup.com" }]);
    expect(missingNames).toEqual([]);
  });

  it("reads a pasted list and reports people without a first and last name", () => {
    const { people, missingNames } = parseInviteText("Luke\tSeiler\tlukeseiler@rocketmail.com\nKyle, Wojton, kwojton@themyautogroup.com\nnoname@themyautogroup.com");
    expect(people.map((p) => p.email)).toEqual(["lukeseiler@rocketmail.com", "kwojton@themyautogroup.com"]);
    expect(missingNames).toEqual(["noname@themyautogroup.com"]);
  });

  it("does not invite people who were already invited", () => {
    const people = [
      { firstName: "Derek", lastName: "Mulvey", email: "derekmulvey@themyautogroup.com" },
      { firstName: "Andrew", lastName: "Boss", email: "aboss@themyautogroup.com" },
    ];
    const { toInvite, alreadyInvited } = splitAlreadyInvited(people, ["DerekMulvey@themyautogroup.com"]);
    expect(toInvite.map((p) => p.email)).toEqual(["aboss@themyautogroup.com"]);
    expect(alreadyInvited.map((p) => p.email)).toEqual(["derekmulvey@themyautogroup.com"]);
  });
});
