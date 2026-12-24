import getAppKeysFromSlug from "@calcom/app-store/_utils/getAppKeysFromSlug";
import { refreshAccessToken } from "@calcom/app-store/basecamp3/lib/helpers";
import { basecampFetch, basecampId } from "@calcom/app-store/basecamp3/lib/request";
import type { BasecampToken } from "@calcom/app-store/basecamp3/lib/types";
import { HttpError } from "@calcom/lib/http-error";
import { defaultHandler } from "@calcom/lib/server/defaultHandler";
import { defaultResponder } from "@calcom/lib/server/defaultResponder";
import prisma from "@calcom/prisma";
import { credentialForCalendarServiceSelect } from "@calcom/prisma/selects/credential";
import type { NextApiRequest } from "next";
import appConfig from "../config.json";

export async function handler(req: NextApiRequest) {
  const userId = req.session?.user?.id;
  if (!userId) {
    throw new HttpError({ statusCode: 401, message: "Unauthorized" });
  }

  const { user_agent } = await getAppKeysFromSlug("basecamp3");

  const credential = await prisma.credential.findFirst({
    where: { userId, type: appConfig.type },
    select: credentialForCalendarServiceSelect,
  });

  if (!credential || credential.type !== appConfig.type) {
    throw new HttpError({ statusCode: 403, message: "No credential found for user" });
  }

  let credentialKey = credential.key as BasecampToken;

  if (!credentialKey.account) {
    return { currentProject: null, projects: [] };
  }

  const accountId = basecampId(credentialKey.account.id);
  if (credentialKey.expires_at < Date.now()) {
    credentialKey = (await refreshAccessToken(credential)) as BasecampToken;
  }

  const url = `https://3.basecampapi.com/${accountId}/projects.json`;
  const resp = await basecampFetch(url, {
    headers: { "User-Agent": user_agent as string, Authorization: `Bearer ${credentialKey.access_token}` },
  });

  if (!resp.ok) {
    throw new HttpError({ statusCode: 400, message: "Failed to fetch Basecamp projects" });
  }

  const projects = await resp.json();
  return { currentProject: credentialKey.projectId, projects };
}

export default defaultHandler({
  GET: Promise.resolve({ default: defaultResponder(handler) }),
});
