/**
 * React Router config.
 *
 * allowedActionOrigins: React Router rejects form submissions (actions) whose
 * `Origin` header does not match the request URL, as CSRF protection. On Render
 * (and most hosts) HTTPS ends at the proxy, so the server sees
 * `http://<host>` while the browser sends `Origin: https://<host>`. The
 * mismatch made every action fail with "400 Bad Request". Listing the app's
 * own host here allows those requests and still blocks other sites.
 *
 * The host comes from SHOPIFY_APP_URL when it is available at build time, plus
 * the known production host as a fallback.
 */

const hosts = new Set(["webteam-zelool.onrender.com"]);

try {
  if (process.env.SHOPIFY_APP_URL) {
    hosts.add(new URL(process.env.SHOPIFY_APP_URL).host);
  }
} catch {
  // Ignore a malformed SHOPIFY_APP_URL; the fallback host still applies.
}

/** @type {import('@react-router/dev/config').Config} */
export default {
  allowedActionOrigins: [...hosts],
};
