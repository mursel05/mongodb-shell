import { ConnectionString } from "mongodb-connection-string-url";
import { isBlockedHostname } from "./net-guard";

const MAX_URI_LENGTH = 2048;

const allowedOptions = new Set(
  [
    "authSource",
    "authMechanism",
    "replicaSet",
    "tls",
    "ssl",
    "tlsAllowInvalidCertificates",
    "tlsAllowInvalidHostnames",
    "tlsInsecure",
    "retryWrites",
    "retryReads",
    "w",
    "wtimeoutMS",
    "journal",
    "readPreference",
    "readPreferenceTags",
    "maxStalenessSeconds",
    "readConcernLevel",
    "appName",
    "directConnection",
    "loadBalanced",
    "srvServiceName",
    "srvMaxHosts",
    "compressors",
    "zlibCompressionLevel",
  ].map((o) => o.toLowerCase()),
);

const allowedAuthMechanisms = new Set(["DEFAULT", "SCRAM-SHA-1", "SCRAM-SHA-256", "PLAIN"]);

export class UriError extends Error {}

export interface SanitizedUri {
  uri: string;
  defaultDb: string;
  display: string;
}

export function sanitizeUri(raw: string): SanitizedUri {
  const input = raw.trim();
  if (!input) throw new UriError("Enter a connection string");
  if (input.length > MAX_URI_LENGTH) throw new UriError("Connection string is too long");

  let cs: ConnectionString;
  try {
    cs = new ConnectionString(input);
  } catch (err) {
    throw new UriError(`Invalid connection string: ${(err as Error).message}`);
  }

  if (cs.hosts.length === 0 || cs.hosts.length > 16) throw new UriError("Connection string must list 1–16 hosts");

  for (const hostPort of cs.hosts) {
    const host = hostPort.replace(/:\d+$/, "");
    if (isBlockedHostname(host)) {
      throw new UriError(`Connections to private or internal addresses are not allowed (${host})`);
    }
  }

  const params = cs.searchParams;
  for (const key of [...params.keys()]) {
    if (!allowedOptions.has(key.toLowerCase())) {
      throw new UriError(`Connection option "${key}" is not supported here`);
    }
  }

  const mechanism = params.get("authMechanism");
  if (mechanism && !allowedAuthMechanisms.has(mechanism.toUpperCase())) {
    throw new UriError(`Auth mechanism "${mechanism}" is not supported here`);
  }

  const defaultDb = decodeURIComponent(cs.pathname.replace(/^\//, "")) || "test";

  const redacted = cs.redact({ replacementString: "****" });

  return { uri: cs.toString(), defaultDb, display: redacted.toString() };
}
