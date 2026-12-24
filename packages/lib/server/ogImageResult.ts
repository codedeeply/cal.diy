/**
 * "refused" means the address or file breaks a rule, so the same input gives the same answer.
 * "unavailable" means a retry may succeed: queue full, timeout, or a failed lookup, connection or response.
 */
export type OgImageResult =
  | { image: string | null; outcome: "complete" }
  | { image: null; outcome: "refused" | "unavailable" };

export const REFUSED: OgImageResult = { image: null, outcome: "refused" };
export const UNAVAILABLE: OgImageResult = { image: null, outcome: "unavailable" };

export class ImageTooLargeError extends Error {}
