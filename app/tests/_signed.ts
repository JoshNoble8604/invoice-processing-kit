// Test helper: sign the request in a FIN-API script-1 input the way the review app does, and
// trust that key, so tests about what FIN-API does with a request need not repeat the signing.
import { newSigningKey, signRequest } from "../lib/signing";

const key = newSigningKey();

export function signedStepInput<T extends Record<string, any>>(input: T): T {
  const t = input?.t;
  const body = t?.body;
  if (!body || typeof body !== "object" || body.signed) return input;
  return { signing_keys: JSON.stringify({ [key.kid]: key.public_key }), ...input, t: { ...t, body: signRequest(key, body) } };
}

/** Stand-in SharePoint drive and folders, as the Configuration data gives every step. */
export const PLACES = {
  sharepoint_drive_id: "b!test-drive", inbox_folder_id: "INBOX", wip_folder_id: "WIP",
  processed_folder_id: "PROCESSED", exceptions_folder_id: "EXCEPTIONS", evidence_folder_id: "EVIDENCE",
};
