import { NextRequest, NextResponse } from "next/server";
import { badRequest, forbidden, parseJsonBody, serverError, tooManyRequests } from "@/lib/http";
import { runMatchQuery } from "@/lib/match";
import { checkSameOrigin, getClientIp } from "@/lib/security";
import { checkRateLimit } from "@/lib/security-core";

interface MatchBody {
  kva?: unknown;
  primary_kv?: unknown;
  primary_config?: unknown;
  secondary_v?: unknown;
  phase?: unknown;
}

export async function POST(req: NextRequest) {
  try {
    if (!checkSameOrigin(req)) return forbidden();
    const rate = checkRateLimit("match:post", getClientIp(req), 120, 60_000);
    if (!rate.allowed) return tooManyRequests(rate.retryAfterSeconds);
    const parsed = await parseJsonBody<MatchBody>(req);
    if ("error" in parsed) return parsed.error;

    const body = parsed.data;
    const kva = Number(body.kva);
    const primary_kv = Number(body.primary_kv);
    const phase = body.phase === undefined ? 3 : Number(body.phase);
    const secondary_v = typeof body.secondary_v === "string" ? body.secondary_v.trim() : "";
    const primary_config = (body.primary_config ?? "any") as "any" | "delta" | "wye";

    if (!["any", "delta", "wye"].includes(primary_config)) {
      return badRequest("Invalid primary_config: expected 'any', 'delta', or 'wye'.");
    }
    if (![1, 3].includes(phase)) {
      return badRequest("Invalid phase: expected 1 or 3.");
    }
    if (
      !Number.isFinite(kva) ||
      kva < 1 ||
      kva > 100000 ||
      !Number.isFinite(primary_kv) ||
      primary_kv < 0.1 ||
      primary_kv > 500 ||
      !secondary_v ||
      secondary_v.length > 64
    ) {
      return badRequest("Invalid spec parameters: kva (1–100000), primary_kv (0.1–500), and secondary_v are required.");
    }

    return NextResponse.json(
      runMatchQuery({ kva, primary_kv, primary_config, secondary_v, phase })
    );
  } catch (error) {
    return serverError("POST /api/match", error, "Failed to run spec matching engine");
  }
}
