import { errorResponse, HttpError, json } from "@/lib/http";
import { getServerInfo } from "@/lib/mongo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET() {
  try {
    try {
      return json(await getServerInfo());
    } catch (err) {
      console.error(err);
      throw new HttpError(503, "The database is unavailable right now. Try again in a moment");
    }
  } catch (err) {
    return errorResponse(err);
  }
}
