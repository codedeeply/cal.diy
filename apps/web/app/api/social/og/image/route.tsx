import { WEBAPP_URL } from "@calcom/lib/constants";
import { App, Generic, getOGImageVersion, Meeting } from "@calcom/lib/OgImages";
import { loadOgImage } from "@calcom/lib/server/ogImage";
import type { OgImageResult } from "@calcom/lib/server/ogImageResult";
import { createWorkQueue } from "@calcom/lib/server/workQueue";
import { ImageResponse } from "next/og";
import type { NextRequest } from "next/server";
import type { SatoriOptions } from "satori";
import { ZodError, z } from "zod";

export const runtime = "nodejs";

const meetingSchema = z.object({
  imageType: z.literal("meeting"),
  title: z.string(),
  names: z.string().array(),
  usernames: z.string().array(),
  meetingProfileName: z.string(),
  meetingImage: z.string().nullable().optional(),
});

const appSchema = z.object({
  imageType: z.literal("app"),
  name: z.string(),
  description: z.string(),
  slug: z.string(),
  logoUrl: z.string(),
});

const genericSchema = z.object({
  imageType: z.literal("generic"),
  title: z.string(),
  description: z.string(),
});

const CACHE_CONTROL: Record<OgImageResult["outcome"], string> = {
  complete: "public, max-age=31536000, immutable, s-maxage=31536000, stale-while-revalidate=31536000",
  // Repeating a refused download is wasteful, but the owner may replace the file behind the same address.
  refused: "public, max-age=86400",
  unavailable: "no-store",
};

/** Each drawing takes tens of megabytes, so a burst of requests must not start them all at once. */
const enqueueDrawing = createWorkQueue({ active: 2, waiting: 32, deadlineMs: 10_000 });

async function loadFont(path: string): Promise<ArrayBuffer> {
  const response = await fetch(new URL(path, WEBAPP_URL));
  if (!response.ok) throw new Error(`Unable to load font ${path}: status ${response.status}`);
  return response.arrayBuffer();
}

async function previewResponse(
  draw: () => ImageResponse,
  etag: string,
  outcome: OgImageResult["outcome"]
): Promise<Response> {
  // Drawing happens while the body is read. Finishing it first turns a failure into a 500, not a broken download.
  const png = await enqueueDrawing(() => new Response(draw().body).arrayBuffer());
  if (!png)
    return new Response("Too many previews are being drawn", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "5" },
    });
  return new Response(png, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": CACHE_CONTROL[outcome],
      // The tag names the template version, so only a complete preview may carry it.
      ...(outcome === "complete" && { ETag: `"${etag}"` }),
    },
  });
}

async function handler(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const imageType = searchParams.get("type");

  try {
    const fontResults = await Promise.allSettled([
      loadFont("/fonts/cal.ttf"),
      loadFont("/fonts/Inter-Regular.ttf"),
      loadFont("/fonts/Inter-Medium.ttf"),
    ]);

    const fontsLoaded = fontResults.every(({ status }) => status === "fulfilled");
    const fonts: SatoriOptions["fonts"] = [];

    if (fontResults[1].status === "fulfilled") {
      fonts.push({ name: "inter", data: fontResults[1].value, weight: 400 });
    }

    if (fontResults[2].status === "fulfilled") {
      fonts.push({ name: "inter", data: fontResults[2].value, weight: 500 });
    }

    if (fontResults[0].status === "fulfilled") {
      fonts.push({ name: "cal", data: fontResults[0].value, weight: 400 });
      fonts.push({ name: "cal", data: fontResults[0].value, weight: 600 });
    }

    const ogConfig = {
      width: 1200,
      height: 630,
      fonts,
    };

    switch (imageType) {
      case "meeting": {
        try {
          const { names, usernames, title, meetingProfileName, meetingImage } = meetingSchema.parse({
            names: searchParams.getAll("names"),
            usernames: searchParams.getAll("usernames"),
            title: searchParams.get("title"),
            meetingProfileName: searchParams.get("meetingProfileName"),
            meetingImage: searchParams.get("meetingImage"),
            imageType,
          });

          const etag = await getOGImageVersion("meeting");
          const { image, outcome } = await loadOgImage(meetingImage);
          const draw = () =>
            new ImageResponse(
              <Meeting
                title={title}
                profile={{ name: meetingProfileName, image }}
                users={names.map((name, index) => ({ name, username: usernames[index] }))}
              />,
              ogConfig
            );

          return await previewResponse(draw, etag, fontsLoaded ? outcome : "unavailable");
        } catch (error) {
          if (error instanceof ZodError) {
            return new Response(
              JSON.stringify({
                error: "Invalid parameters for meeting image",
                message:
                  "Required parameters: title, meetingProfileName. Optional: names, usernames, meetingImage",
              }),
              {
                status: 400,
                headers: { "Content-Type": "application/json" },
              }
            );
          }
          throw error;
        }
      }
      case "app": {
        try {
          const { name, description, slug, logoUrl } = appSchema.parse({
            name: searchParams.get("name"),
            description: searchParams.get("description"),
            slug: searchParams.get("slug"),
            logoUrl: searchParams.get("logoUrl"),
            imageType,
          });

          // Get SVG hash for the app
          const svgHashesModule = await import("@calcom/web/public/app-store/svg-hashes.json");
          const SVG_HASHES = svgHashesModule.default ?? {};
          const svgHash = SVG_HASHES[slug] ?? undefined;

          const etag = await getOGImageVersion("app", { svgHash });
          const { image, outcome } = await loadOgImage(logoUrl);
          const draw = () =>
            new ImageResponse(
              <App
                name={name}
                description={description}
                slug={slug}
                logoUrl={image ?? ""}
                disableLogoBlur={logoUrl.includes("dark")}
              />,
              ogConfig
            );

          return await previewResponse(draw, etag, fontsLoaded ? outcome : "unavailable");
        } catch (error) {
          if (error instanceof ZodError) {
            return new Response(
              JSON.stringify({
                error: "Invalid parameters for app image",
                message: "Required parameters: name, description, slug",
              }),
              {
                status: 400,
                headers: { "Content-Type": "application/json" },
              }
            );
          }
          throw error;
        }
      }

      case "generic": {
        try {
          const { title, description } = genericSchema.parse({
            title: searchParams.get("title"),
            description: searchParams.get("description"),
            imageType,
          });

          const etag = await getOGImageVersion("generic");
          const draw = () => new ImageResponse(<Generic title={title} description={description} />, ogConfig);

          return await previewResponse(draw, etag, fontsLoaded ? "complete" : "unavailable");
        } catch (error) {
          if (error instanceof ZodError) {
            return new Response(
              JSON.stringify({
                error: "Invalid parameters for generic image",
                message: "Required parameters: title, description",
              }),
              {
                status: 400,
                headers: { "Content-Type": "application/json" },
              }
            );
          }
          throw error;
        }
      }

      default:
        return new Response("Wrong image type", { status: 404 });
    }
  } catch {
    return new Response("Internal server error", {
      status: 500,
      headers: { "Cache-Control": "no-store" },
    });
  }
}

export { handler as GET };
