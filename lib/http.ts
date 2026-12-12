import { NextRequest, NextResponse } from "next/server";

const MAX_JSON_BYTES = 16 * 1024;

export function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

export function forbidden(error = "Request origin rejected.") {
  return NextResponse.json({ error }, { status: 403 });
}

export function tooManyRequests(retryAfterSeconds: number) {
  return NextResponse.json(
    { error: "Too many requests. Please wait a moment and try again." },
    {
      status: 429,
      headers: { "Retry-After": String(Math.max(1, retryAfterSeconds)) },
    }
  );
}

export function serverError(scope: string, error: unknown, message: string) {
  const errName = error instanceof Error ? error.message : String(error);
  console.error(`${scope} error: ${errName}`);
  return NextResponse.json({ error: message }, { status: 500 });
}

export async function parseJsonBody<T>(req: NextRequest): Promise<{ data: T } | { error: NextResponse }> {
  try {
    const raw = await req.text();
    if (Buffer.byteLength(raw, "utf-8") > MAX_JSON_BYTES) {
      return {
        error: NextResponse.json({ error: "Request body exceeds size limit." }, { status: 413 }),
      };
    }
    return { data: JSON.parse(raw) as T };
  } catch {
    return { error: badRequest("Invalid JSON request body.") };
  }
}

export function isValidCalendarDate(dateStr: string): boolean {
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() + 1 === month && dt.getUTCDate() === day;
}
