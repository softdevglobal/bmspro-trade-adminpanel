/** The demo page's only calls: open the link (/api/demo/open) and report progress (/api/demo/event). */
export async function post(url: string, body: Record<string, unknown>): Promise<{ status: number; body: { error?: string; code?: string } }> {
  try {
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: { error: "No connection. Check your internet and try again.", code: "TRY_AGAIN" } };
  }
}
