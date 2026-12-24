import { WEBAPP_URL } from "@calcom/lib/constants";
import { HttpError } from "@calcom/lib/http-error";
import { prisma } from "@calcom/prisma";
import type { CredentialPayload } from "@calcom/types/Credential";
import appConfig from "../config.json";
import { getBasecampKeys } from "./getBasecampKeys";
import { basecampFetch } from "./request";
import type { BasecampToken } from "./types";

export const refreshAccessToken = async (credential: CredentialPayload) => {
  if (credential.type !== appConfig.type) {
    throw new HttpError({ statusCode: 403, message: "Not a Basecamp credential" });
  }
  const { client_id: clientId, client_secret: clientSecret, user_agent: userAgent } = await getBasecampKeys();
  const credentialKey = credential.key as BasecampToken;
  const tokenInfo = await basecampFetch(
    `https://launchpad.37signals.com/authorization/token?type=refresh&refresh_token=${credentialKey.refresh_token}&client_id=${clientId}&redirect_uri=${WEBAPP_URL}&client_secret=${clientSecret}`,
    { method: "POST", headers: { "User-Agent": userAgent } }
  );
  const tokenInfoJson = await tokenInfo.json();
  tokenInfoJson["expires_at"] = Date.now() + 1000 * 3600 * 24 * 14;
  const newCredential = await prisma.credential.update({
    where: { id: credential.id },
    data: {
      key: { ...credentialKey, ...tokenInfoJson },
    },
  });
  return newCredential.key;
};
