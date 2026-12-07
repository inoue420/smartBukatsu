const DEFAULT_ABSENCE_DEADLINE_DAYS_BEFORE = 3;
const MAX_ABSENCE_DEADLINE_HOURS_BEFORE_START = 6;
const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;

function normalizeAbsenceDeadlineDays(value) {
  const days = Number(value);
  return Number.isInteger(days) && days >= 0 && days <= 365
    ? days
    : DEFAULT_ABSENCE_DEADLINE_DAYS_BEFORE;
}

function isAbsenceDeadlineHours(value) {
  return Number.isInteger(value) && value >= 0 && value <= MAX_ABSENCE_DEADLINE_HOURS_BEFORE_START;
}

function absenceDeadline(event, date, daysBefore, hoursBeforeStart, reportType = "absence") {
  const days = normalizeAbsenceDeadlineDays(daysBefore);
  const dayDeadline = Date.parse(`${date}T00:00:00+09:00`) - days * DAY_MS;
  if (reportType !== "late" && days > 0) return dayDeadline;

  const schedule = event.timeSchedules?.[date];
  const allDay = (schedule?.isAllDay ?? event.isAllDay) === true;
  const customStart = schedule?.start;
  const start = typeof customStart === "string" && customStart ? customStart : event.startTime;
  if (allDay || typeof start !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(start)) {
    return dayDeadline;
  }

  const startTime = Date.parse(`${date}T${start}:00+09:00`);
  if (reportType === "late") return startTime;
  const hours = isAbsenceDeadlineHours(hoursBeforeStart) ? hoursBeforeStart : 0;
  return startTime - hours * HOUR_MS;
}

module.exports = {
  MAX_ABSENCE_DEADLINE_HOURS_BEFORE_START,
  absenceDeadline,
  isAbsenceDeadlineHours,
};
