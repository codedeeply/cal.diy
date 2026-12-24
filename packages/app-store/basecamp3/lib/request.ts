import { HttpError } from "@calcom/lib/http-error";
import { z } from "zod";

export const decimalIdSchema = z
  .string()
  .regex(/^[0-9]+$/)
  .refine((id) => id.trim() === id);

export function basecampId(id: string | number): string {
  return z.union([decimalIdSchema, z.number().int().nonnegative().safe()]).transform(String).parse(id);
}

export async function basecampFetch(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    // These JSON/OAuth endpoints do not use the documented file-download redirects.
    const response = await fetch(url, { ...init, redirect: "error" });
    if (response.status >= 300 && response.status < 400) {
      throw new HttpError({ statusCode: 502, message: "Unexpected Basecamp redirect" });
    }
    return response;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    // Fetch rejects for a refused redirect. Its error is dropped because it can contain the URL, which may hold tokens.
    throw new HttpError({ statusCode: 502, message: "Basecamp request failed or was redirected" });
  }
}
