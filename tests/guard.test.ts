import { afterEach, describe, expect, it } from "vitest";
import { isBlockedAddress, isBlockedHostname } from "@/lib/net-guard";
import { sanitizeUri, UriError } from "@/lib/uri";

afterEach(() => {
  delete process.env.INTERNAL_HOSTS;
});

describe("net guard", () => {
  it("blocks private, loopback, link-local and metadata addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    for (const ip of ["8.8.8.8", "34.120.1.1", "2606:4700::1111"]) expect(isBlockedAddress(ip), ip).toBe(false);
  });

  it("blocks internal hostnames unless allowlisted", () => {
    expect(isBlockedHostname("localhost")).toBe(true);
    expect(isBlockedHostname("metadata.google.internal")).toBe(true);
    expect(isBlockedHostname("mongo.svc.local")).toBe(true);
    expect(isBlockedHostname("cluster0.abc.mongodb.net")).toBe(false);
    process.env.INTERNAL_HOSTS = "primary.mongo--abc.addon.code.run";
    expect(isBlockedHostname("primary.mongo--abc.addon.code.run")).toBe(false);
  });
});

describe("sanitizeUri", () => {
  it("accepts a normal URI and redacts the password", () => {
    const r = sanitizeUri("mongodb+srv://bob:s3cret@cluster0.abc.mongodb.net/shop?retryWrites=true&w=majority");
    expect(r.defaultDb).toBe("shop");
    expect(r.display).not.toContain("s3cret");
  });

  it("rejects private hosts", () => {
    expect(() => sanitizeUri("mongodb://127.0.0.1:27017")).toThrow(UriError);
    expect(() => sanitizeUri("mongodb://a.example.com,10.0.0.5:27017/?replicaSet=rs")).toThrow(UriError);
    expect(() => sanitizeUri("mongodb://localhost")).toThrow(UriError);
  });

  it("rejects options that read local files or use server credentials", () => {
    expect(() => sanitizeUri("mongodb://h.example.com/?tlsCAFile=/etc/passwd")).toThrow(UriError);
    expect(() => sanitizeUri("mongodb://h.example.com/?tlsCertificateKeyFile=/x")).toThrow(UriError);
    expect(() => sanitizeUri("mongodb://h.example.com/?authMechanism=MONGODB-AWS")).toThrow(UriError);
    expect(() => sanitizeUri("mongodb://h.example.com/?proxyHost=10.0.0.1")).toThrow(UriError);
  });
});
