// Signs Firebase shaped ID tokens with a throwaway key and answers the one
// certs request the Worker makes, so a test can sign in a staff or Google user
// through the REAL verifyFirebaseToken. Every other outside request is refused
// and written down: nothing in a test that uses this can reach the network.
export async function fakeGoogle(projectId, extra) {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  jwk.kid = "test-kid";
  const refused = [];
  globalThis.fetch = async function (url) {
    const u = String(url && url.url ? url.url : url);
    if (u.indexOf("googleapis.com/") !== -1 && u.indexOf("securetoken") !== -1) {
      return new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (extra) { const r = await extra(new URL(u), arguments[1] || {}); if (r) { return r; } }
    refused.push(u);
    throw new Error("outside request refused by the test: " + u);
  };
  const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
  return {
    refused: refused,
    token: async function (email, authTime) {
      const now = Math.floor(Date.now() / 1000);
      const head = b64({ alg: "RS256", kid: "test-kid", typ: "JWT" });
      const body = b64({ iss: "https://securetoken.google.com/" + (projectId || "test"), aud: projectId || "test", sub: "sub-" + email, email: email, email_verified: true, firebase: { identities: { "google.com": ["sub-" + email] }, sign_in_provider: "google.com" }, exp: now + 3600, iat: now, auth_time: authTime === undefined ? now : authTime });
      const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(head + "." + body));
      return head + "." + body + "." + Buffer.from(sig).toString("base64url");
    }
  };
}
