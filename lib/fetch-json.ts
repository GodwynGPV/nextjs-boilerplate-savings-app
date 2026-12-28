export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Fetch JSON and throw on failure, so failed requests are never treated as data. */
export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    if (res.status === 401 && typeof window !== "undefined") {
      window.location.assign(`/login?from=${encodeURIComponent(window.location.pathname)}`);
    }
    const body = await res.json().catch(() => null);
    throw new ApiError(res.status, typeof body?.error === "string" ? body.error : "Something went wrong. Please try again.");
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

export function sendJson<T>(method: "POST" | "PATCH", url: string, data: unknown): Promise<T> {
  return fetchJson<T>(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}
