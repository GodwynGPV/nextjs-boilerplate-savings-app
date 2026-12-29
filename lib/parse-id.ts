/** Parse a route id. Returns null unless it is a valid Postgres serial. */
export function parseId(value: string): number | null {
  const id = Number(value);
  return /^\d+$/.test(value) && id > 0 && id <= 2_147_483_647 ? id : null;
}
