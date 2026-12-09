import { describe, expect, it } from "vitest";
import { getActivityStatus, isActiveInLastWeek, progressPopulation, resolveLastActive } from "@/lib/teamActivity";

const now = Date.parse("2026-12-09T14:00:00Z");
describe("Team last active", () => {
  it("is blank for someone who never signed in, even with other activity recorded", () => {
    expect(resolveLastActive(null, [])).toBeNull();
    expect(resolveLastActive(null, ["2026-12-09T02:23:00Z"])).toBeNull();
    expect(getActivityStatus(resolveLastActive(null, []), now).label).toBe("Never active");
    expect(isActiveInLastWeek(resolveLastActive(undefined, ["2026-12-09T02:23:00Z"]), now)).toBe(false);
  });
  it("uses the sign-in time when there is no later completed practice session", () => {
    expect(resolveLastActive("2026-11-06T04:58:00Z", [])).toBe("2026-11-06T04:58:00.000Z");
    expect(resolveLastActive("2026-11-06T04:58:00Z", ["2026-10-01T00:00:00Z", null])).toBe("2026-11-06T04:58:00.000Z");
  });
  it("uses the most recent completed practice session when it is later than the sign-in", () => {
    expect(resolveLastActive("2026-10-13T23:44:00Z", ["2026-10-13T23:50:28Z", "2026-10-13T23:46:00Z"])).toBe("2026-10-13T23:50:28.000Z");
  });
  it("drives Active and Needs attention from that time", () => {
    expect(getActivityStatus(resolveLastActive("2026-12-09T02:51:00Z"), now).label).toBe("Active");
    expect(getActivityStatus(resolveLastActive("2026-11-06T04:58:00Z"), now).label).toBe("Needs attention");
  });
});

describe("Team progress population", () => {
  const person = (user_id: string, has_signed_in: boolean, is_super_admin = false) => ({ user_id, has_signed_in, is_super_admin });
  it("counts signed-in managers and salespeople, leaving out super admins and people who never signed in", () => {
    const result = progressPopulation([
      person("manager", true), person("rep", true), person("admin", true, true),
      person("invited-1", false), person("invited-2", false),
    ]);
    expect(result).toEqual({ userIds: ["manager", "rep"], countedCount: 2, notSignedInCount: 2 });
  });
  it("does not report a never-signed-in super admin as an invited person", () => {
    expect(progressPopulation([person("admin", false, true)])).toEqual({ userIds: [], countedCount: 0, notSignedInCount: 0 });
  });
});
