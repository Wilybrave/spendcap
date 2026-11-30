// Local calendar days as "YYYY-MM-DD" strings. Everything is in the machine's own time zone.

export function dayOf(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function today(): string {
  return process.env.SPENDCAP_TODAY || dayOf(new Date());
}

export function monthOf(day: string): string {
  return day.slice(0, 7);
}

function parse(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d, 12); // noon: no DST edge
}

export function addDays(day: string, n: number): string {
  const d = parse(day);
  d.setDate(d.getDate() + n);
  return dayOf(d);
}

export function daysInMonth(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

export function firstOfMonth(month: string): string {
  return `${month}-01`;
}

export function lastOfMonth(month: string): string {
  return `${month}-${String(daysInMonth(month)).padStart(2, "0")}`;
}

/** Days from `day` to the end of its month, counting `day` itself. */
export function daysLeftInMonth(day: string): number {
  return daysInMonth(monthOf(day)) - Number(day.slice(8, 10)) + 1;
}

export function isDay(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && dayOf(parse(s)) === s;
}

export function monthName(month: string): string {
  return parse(`${month}-01`).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}
