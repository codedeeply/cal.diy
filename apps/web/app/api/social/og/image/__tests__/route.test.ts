import { getOGImageVersion } from "@calcom/lib/OgImages";
import { loadOgImage } from "@calcom/lib/server/ogImage";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { GET } from "../route";

vi.mock("next/og", () => ({
  ImageResponse: vi.fn().mockImplementation(function () {
    return {
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3, 4]));
          controller.close();
        },
      }),
    };
  }),
}));
vi.mock("@calcom/lib/server/ogImage", () => ({ loadOgImage: vi.fn() }));

vi.mock("@calcom/lib/OgImages", async (importOriginal) => {
  return await importOriginal();
});

vi.mock(import("@calcom/lib/constants"), async (importOriginal) => {
  return await importOriginal();
});

vi.mock("@calcom/web/public/app-store/svg-hashes.json", () => ({
  default: {
    huddle01video: "81a0653b",
    zoomvideo: "d1c78abf",
  },
}));

global.fetch = vi.fn();

function createNextRequest(url: string): NextRequest {
  const request = new Request(url, { method: "GET" });
  return new NextRequest(request);
}

describe("GET /api/social/og/image", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(loadOgImage).mockResolvedValue({ image: null, outcome: "refused" });

    vi.mocked(global.fetch).mockImplementation(async () => new Response(new Uint8Array(8)));
  });

  test("invalid meeting images fall back without a route error", async () => {
    const response = await GET(
      createNextRequest(
        "http://example.com/api/social/og/image?type=meeting&title=Test&meetingProfileName=John&meetingImage=http://127.0.0.1/a"
      )
    );
    expect(response.status).toBe(200);
    expect(loadOgImage).toHaveBeenCalledWith("http://127.0.0.1/a");
    const { ImageResponse } = await import("next/og");
    expect(vi.mocked(ImageResponse).mock.calls[0][0]).toMatchObject({
      props: { profile: { name: "John", image: null } },
    });
  });

  test("invalid app logos fall back without a route error", async () => {
    const response = await GET(
      createNextRequest(
        "http://example.com/api/social/og/image?type=app&name=Test&description=Test&slug=test&logoUrl=file:///etc/passwd"
      )
    );
    expect(response.status).toBe(200);
    const { ImageResponse } = await import("next/og");
    expect(vi.mocked(ImageResponse).mock.calls[0][0]).toMatchObject({ props: { logoUrl: "" } });
  });

  test.each([
    [
      "complete",
      "public, max-age=31536000, immutable, s-maxage=31536000, stale-while-revalidate=31536000",
      true,
    ],
    ["refused", "public, max-age=86400", false],
    ["unavailable", "no-store", false],
  ] as const)("a requested image that is %s sends cache-control %s", async (outcome, cacheControl, hasEtag) => {
    vi.mocked(loadOgImage).mockResolvedValue({ image: null, outcome });
    for (const params of [
      "type=meeting&title=Test&meetingProfileName=John&meetingImage=https://a.example/a",
      "type=app&name=Test&description=Test&slug=test&logoUrl=https://a.example/a",
    ]) {
      const response = await GET(createNextRequest(`http://example.com/api/social/og/image?${params}`));
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe(cacheControl);
      expect(response.headers.has("ETag")).toBe(hasEtag);
    }
  });

  test("draws two previews at a time, queues 32 and answers the rest with an uncached 503", async () => {
    const { ImageResponse } = await import("next/og");
    const finish: (() => void)[] = [];
    vi.mocked(ImageResponse).mockImplementation(function () {
      return {
        body: new ReadableStream({
          start(controller) {
            finish.push(() => controller.close());
          },
        }),
      } as never;
    });
    const responses = Array.from({ length: 40 }, () =>
      GET(createNextRequest("http://example.com/api/social/og/image?type=generic&title=A&description=B"))
    );
    const settled: Response[] = [];
    for (const response of responses) response.then((value) => settled.push(value));
    await vi.waitFor(() => expect(settled).toHaveLength(6));
    for (const response of settled) {
      expect(response.status).toBe(503);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    }
    for (let i = 0; i < 34; i++) {
      await vi.waitFor(() => expect(finish.length).toBeGreaterThan(i));
      expect(finish.length).toBeLessThanOrEqual(i + 2);
      finish[i]();
    }
    const statuses = (await Promise.all(responses)).map(({ status }) => status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(34);
  });

  test("a drawing failure is an uncached error, not a broken download", async () => {
    const { ImageResponse } = await import("next/og");
    vi.mocked(ImageResponse).mockImplementation(function () {
      return {
        body: new ReadableStream({ start: (controller) => controller.error(new Error("draw")) }),
      } as never;
    });
    const response = await GET(
      createNextRequest("http://example.com/api/social/og/image?type=generic&title=A&description=B")
    );
    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  describe("Validation errors (400 Bad Request)", () => {
    test("meeting type: returns 400 when required parameters are missing", async () => {
      const request = createNextRequest("http://example.com/api/social/og/image?type=meeting");
      const response = await GET(request);

      expect(response.status).toBe(400);
      expect(response.headers.get("Content-Type")).toBe("application/json");

      const errorData = await response.json();
      expect(errorData.error).toBe("Invalid parameters for meeting image");
      expect(errorData.message).toBe(
        "Required parameters: title, meetingProfileName. Optional: names, usernames, meetingImage"
      );
    });

    test("app type: returns 400 when required parameters are missing", async () => {
      const request = createNextRequest("http://example.com/api/social/og/image?type=app");
      const response = await GET(request);

      expect(response.status).toBe(400);
      const errorData = await response.json();
      expect(errorData.error).toBe("Invalid parameters for app image");
      expect(errorData.message).toBe("Required parameters: name, description, slug");
    });

    test("generic type: returns 400 when required parameters are missing", async () => {
      const request = createNextRequest("http://example.com/api/social/og/image?type=generic");
      const response = await GET(request);

      expect(response.status).toBe(400);
      const errorData = await response.json();
      expect(errorData.error).toBe("Invalid parameters for generic image");
      expect(errorData.message).toBe("Required parameters: title, description");
    });
  });

  describe("Not found errors (404 Not Found)", () => {
    test("returns 404 when no type parameter is provided", async () => {
      const request = createNextRequest("http://example.com/api/social/og/image");
      const response = await GET(request);

      expect(response.status).toBe(404);
      expect(await response.text()).toBe("Wrong image type");
    });

    test("returns 404 when invalid type parameter is provided", async () => {
      const request = createNextRequest("http://example.com/api/social/og/image?type=invalid");
      const response = await GET(request);

      expect(response.status).toBe(404);
      expect(await response.text()).toBe("Wrong image type");
    });
  });

  describe("Server errors (500 Internal Server Error)", () => {
    test("returns 500 when ImageResponse throws", async () => {
      const { ImageResponse } = await import("next/og");
      vi.mocked(ImageResponse).mockImplementation(function () {
        throw new Error("ImageResponse failed");
      });

      const request = createNextRequest(
        "http://example.com/api/social/og/image?type=meeting&title=Test&meetingProfileName=John"
      );
      const response = await GET(request);

      expect(response.status).toBe(500);
      expect(await response.text()).toBe("Internal server error");
    });
  });

  describe("getOGImageVersion with SVG hash", () => {
    test("app type: ETag changes when SVG hash is provided", async () => {
      const etagWithoutHash = await getOGImageVersion("app");
      const etagWithHash = await getOGImageVersion("app", {
        slug: "huddle01video",
        svgHash: "81a0653b",
      });

      expect(etagWithoutHash).toBeTruthy();
      expect(etagWithHash).toBeTruthy();
      expect(etagWithHash).not.toBe(etagWithoutHash);
    });

    test("app type: different SVG hashes produce different ETags", async () => {
      const etagHash1 = await getOGImageVersion("app", {
        slug: "huddle01video",
        svgHash: "81a0653b",
      });
      const etagHash2 = await getOGImageVersion("app", {
        slug: "zoomvideo",
        svgHash: "d1c78abf",
      });

      expect(etagHash1).toBeTruthy();
      expect(etagHash2).toBeTruthy();
      expect(etagHash1).not.toBe(etagHash2);
    });
  });
});
