const APP_TIME_ZONE = "Asia/Manila";

/** Parse a stored YYYY-MM-DD as that calendar day, whatever the machine's time zone. */
export function parseDateOnly(value: string): Date {
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  return new Date(year, month - 1, day);
}

/** Format a date's calendar day as YYYY-MM-DD. */
export function toISODateString(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** The current calendar day in the Philippines. Servers usually run in UTC, 8 hours behind. */
export function todayInManila(): Date {
  return parseDateOnly(new Intl.DateTimeFormat("en-CA", { timeZone: APP_TIME_ZONE }).format(new Date()));
}

/** Go back by whole months, stopping at the end of shorter months (Mar 31 -> Feb 28). */
export function subtractMonths(date: Date, months: number): Date {
  const lastDay = new Date(date.getFullYear(), date.getMonth() - months + 1, 0).getDate();
  return new Date(date.getFullYear(), date.getMonth() - months, Math.min(date.getDate(), lastDay));
}

/** True for a real calendar date in YYYY-MM-DD form. */
export function isDateString(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && toISODateString(parseDateOnly(value)) === value;
}
