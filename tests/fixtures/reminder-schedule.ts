import { DAY_MS } from "@/lib/domain/agreement-schedule";

const minute = 60_000;

/** Evaluated at the same clock by the projection and by the database scheduler fixture. */
export const reminderScheduleCases = [
  { label: "parallel", ordered: false, days: 3, deadline: DAY_MS, firstDue: -minute, lastDue: -2 * minute, queued: ["first", "last"] },
  { label: "ordered", ordered: true, days: 3, deadline: DAY_MS, firstDue: -minute, lastDue: -2 * minute, queued: ["first"] },
  { label: "reminders off", ordered: false, days: 0, deadline: DAY_MS, firstDue: -minute, lastDue: -minute, queued: [] },
  { label: "deadline before eligibility", ordered: false, days: 3, deadline: 2 * minute, firstDue: 5 * minute, lastDue: 5 * minute, queued: [] },
  { label: "another reminder restarted the interval", ordered: false, days: 3, deadline: DAY_MS,
    firstDue: -minute, lastDue: -minute, afterManual: 5 * minute, queued: ["last"] },
] satisfies {
  label: string; ordered: boolean; days: number; deadline: number; firstDue: number; lastDue: number;
  afterManual?: number; queued: string[];
}[];

export function reminderFixtureTimes(scenario: typeof reminderScheduleCases[number], now: number) {
  const iso = (offset: number) => new Date(now + offset).toISOString();
  const interval = scenario.days * DAY_MS;
  return {
    deadline: iso(scenario.deadline),
    firstInvited: iso(scenario.firstDue - interval),
    lastInvited: iso(scenario.lastDue - interval),
    firstReminded: scenario.afterManual === undefined ? undefined : iso(scenario.afterManual - interval),
    firstDue: now + (scenario.afterManual ?? scenario.firstDue),
    lastDue: now + scenario.lastDue,
  };
}
