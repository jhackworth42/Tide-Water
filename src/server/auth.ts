import { createHash, timingSafeEqual } from "node:crypto";
import { getIdentity } from "../../cursor/identity";
import { sql } from "./db";
import { ApiError } from "./errors";
import { getSetting } from "./settings";

export type Caller = { via: "token" } | { via: "session"; name: string };

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * Lets in either the signed-in owner or a client that holds FINANCE_API_TOKEN.
 *
 * The host's gate has already turned away anyone it does not know. This check is the
 * app's own: the ledger belongs to the first person who opens it, so changing who can
 * open the app does not hand over their finances. An API key that passes the gate names
 * a program, not a person, so it needs the token as well.
 */
export async function authorize(request: Request): Promise<Caller> {
  const header = request.headers.get("authorization");
  if (header) {
    const token = header.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    const expected = process.env.FINANCE_API_TOKEN?.trim();
    if (!token || !expected || !timingSafeEqual(digest(token), digest(expected))) {
      throw new ApiError(401, "invalid_token", "The bearer token is not valid");
    }
    return { via: "token" };
  }

  const identity = await getIdentity(request);
  if (!identity.verified || identity.kind !== "person") {
    throw new ApiError(401, "unauthorized", "Sign in, or send Authorization: Bearer <FINANCE_API_TOKEN>");
  }
  if (!["GET", "HEAD"].includes(request.method)) refuseCrossSite(request);

  let owner = await getSetting<string>("owner", sql);
  if (owner === null) {
    await sql("insert into app_settings (key, value) values ('owner', $1::jsonb) on conflict do nothing", [
      JSON.stringify(identity.sub),
    ]);
    owner = await getSetting<string>("owner");
  }
  if (owner !== identity.sub && !(await getSetting<boolean>("share_with_viewers"))) {
    throw new ApiError(403, "not_owner", "This ledger belongs to someone else. They can share it in Settings.");
  }
  return { via: "session", name: identity.name };
}

/** Stops another site from sending a write with the owner's session. */
function refuseCrossSite(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  // The gate strips this header from anything a browser sends, so it only marks a bot
  // the owner asked to act for them.
  if (request.headers.get("x-cursor-automated-caller") === "bot") return;
  const origin = request.headers.get("origin");
  const ok = site ? site === "same-origin" || site === "none" : Boolean(origin) && origin !== "null";
  if (!ok) throw new ApiError(403, "cross_site", "Writes have to come from the app itself or carry a bearer token");
}
