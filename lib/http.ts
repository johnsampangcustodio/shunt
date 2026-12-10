import { NextRequest, NextResponse } from "next/server";

export function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

export function serverError(scope: string, error: unknown, message: string) {
  console.error(`${scope} error:`, error);
  return NextResponse.json({ error: message }, { status: 500 });
}

export async function parseJsonBody<T>(req: NextRequest): Promise<{ data: T } | { error: NextResponse }> {
  try {
    return { data: (await req.json()) as T };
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
