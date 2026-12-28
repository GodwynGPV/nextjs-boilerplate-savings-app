/** Only allow redirects to a path on this site. */
export function safeRedirectPath(path: string | null): string {
  return path && /^\/(?![/\\])[^\\\s]*$/.test(path) ? path : "/";
}
