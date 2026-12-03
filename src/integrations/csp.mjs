// SEC-08 (external audit, 03/12/2026). GitHub Pages cannot send response headers, so the
// Content-Security-Policy goes in a <meta http-equiv> on every built page instead.
//
// It is added after the build rather than written in Base.astro because the policy has to name
// each inline script by its SHA-256 hash, and only the built HTML holds those scripts exactly as
// the browser sees them: the theme script in Base.astro, plus the small module scripts Astro
// inlines (the chrome kit's menu-close script, the 404 page's script), and the same for inline
// <style> blocks. Hashing the final bytes
// means a later edit to any of them cannot leave a stale hash behind.
//
// The meta goes straight after <meta charset>, ahead of the theme script, because a meta policy
// only governs what comes after it. frame-ancestors, report-uri and sandbox are ignored in a meta
// policy, so they are left out. JSON-LD is a data block, never executed, so it needs no hash.
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const INLINE_SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
const INLINE_STYLE = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const CHARSET = /<meta charset="utf-8"\s*\/?>/i;

const sha256 = (text) =>
  `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

function isExecutable(attrs) {
  if (/\bsrc\s*=/i.test(attrs)) return false;
  const type = attrs
    .match(/\btype\s*=\s*"([^"]*)"/i)?.[1]
    ?.trim()
    .toLowerCase();
  return (
    type === undefined ||
    type === "" ||
    type === "module" ||
    type.includes("javascript")
  );
}

/** Where Cloudflare Web Analytics loads its beacon from, and where the beacon reports to. */
export const CF_BEACON_SCRIPT = "https://static.cloudflareinsights.com";
export const CF_BEACON_CONNECT = "https://cloudflareinsights.com";

/** The policy for one page, given its built HTML. Exported for the e2e test. */
export function policyFor(html) {
  const scripts = new Set();
  for (const [, attrs, body] of html.matchAll(INLINE_SCRIPT)) {
    if (isExecutable(attrs) && body.length > 0) scripts.add(sha256(body));
  }
  // Astro inlines a page's small stylesheets (the 404 page's not-found.css) as <style> blocks.
  const styles = new Set();
  for (const [, body] of html.matchAll(INLINE_STYLE)) {
    if (body.length > 0) styles.add(sha256(body));
  }
  return [
    "default-src 'self'",
    // Cloudflare's proxy injects its Web Analytics beacon into every page (cookieless, no storage;
    // the privacy page says so). Mark chose to allow it rather than switch it off, 03/12/2026.
    ["script-src 'self'", CF_BEACON_SCRIPT, ...[...scripts].sort()].join(" "),
    ["style-src 'self'", ...[...styles].sort()].join(" "),
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' ${CF_BEACON_CONNECT}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

async function* htmlFiles(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* htmlFiles(path);
    else if (entry.name.endsWith(".html")) yield path;
  }
}

/** @returns {import('astro').AstroIntegration} */
export default function csp() {
  return {
    name: "markpitt-csp",
    hooks: {
      "astro:build:done": async ({ dir, logger }) => {
        let pages = 0;
        for await (const file of htmlFiles(fileURLToPath(dir))) {
          const html = await readFile(file, "utf8");
          if (!CHARSET.test(html)) {
            throw new Error(
              `${file}: no <meta charset="utf-8">, so nowhere to put the CSP meta`,
            );
          }
          const meta = `<meta http-equiv="Content-Security-Policy" content="${policyFor(html)}">`;
          await writeFile(
            file,
            html.replace(CHARSET, (m) => m + meta),
          );
          pages += 1;
        }
        logger.info(`Content-Security-Policy meta added to ${pages} page(s)`);
      },
    },
  };
}
