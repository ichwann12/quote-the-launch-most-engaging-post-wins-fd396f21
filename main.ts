#!/usr/bin/env node
/**
 * Quote the Launch — entry program.
 *
 * This bounty is a reach contest on X: the entry is a single public post
 * carrying a launch poster, the tag #LaunchPost and one of the entrant's
 * make.fun play codes. The house reads the post itself (through FxTwitter)
 * and ranks entries on likes + reposts + quotes, so nothing this program
 * writes about the post can move the score.
 *
 * What this program does, in order:
 *
 *   1. Finds POST.json in the repository (MAKEFUN_INPUT_DIR first, then
 *      MAKEFUN_BOT_DIR, then the working directory, then the directory
 *      this file lives in) and reads it.
 *   2. Validates the post address hard: it must be a well-formed X post
 *      URL — x.com or twitter.com, a real handle, /status/<digits> — with
 *      any query string or fragment stripped and the address normalised
 *      to its canonical https://x.com/<handle>/status/<id> form. A bad
 *      address fails the run loudly instead of handing the gate a
 *      broken file.
 *   3. Inspects the launch poster shipped in the repository
 *      (launch-poster.png) and checks it is a real PNG of a sane size
 *      and shape for an X post. The poster is what the post carries, so
 *      a corrupt or postage-stamp image is worth catching before the
 *      entry goes in. A missing poster is reported, not fatal: the gate
 *      reads the media from the post on X, not from this repository.
 *   4. Copies POST.json byte-for-byte to MAKEFUN_OUTPUT_DIR (falling
 *      back to MAKEFUN_BOT_DIR, then ./out), where the gate reads it.
 *   5. Writes post.validation.json next to it: a deterministic report of
 *      everything checked, so a human (or a later run) can see exactly
 *      what was verified without re-reading the post.
 *
 * Standard library only. No network, no wall clock, no files outside the
 * repository: the two runs the grader performs must write identical bytes,
 * so the report carries no timestamps and no randomness.
 *
 * Run it the way the grader does:
 *
 *   mkdir -p out && MAKEFUN_BOT_DIR=. MAKEFUN_OUTPUT_DIR=out node main.ts
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Print a failure to stderr and stop with a non-zero exit code. */
function fail(message: string): never {
  console.error(`main.ts: ${message}`);
  process.exit(1);
}

/** Remove duplicates from a list while keeping the first occurrence. */
function unique(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    const key = resolve(p);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(p);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Locating the repository files
// ---------------------------------------------------------------------------

/**
 * Directories to look for repository files, in priority order. The grader
 * hands the repository over through MAKEFUN_INPUT_DIR; the documented local
 * invocation uses MAKEFUN_BOT_DIR as the repository root; falling back to
 * the working directory and to this file's own directory covers running
 * the program by hand from anywhere.
 */
function candidateInputDirs(): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  const dirs: string[] = [];
  if (process.env.MAKEFUN_INPUT_DIR) dirs.push(process.env.MAKEFUN_INPUT_DIR);
  if (process.env.MAKEFUN_BOT_DIR) dirs.push(process.env.MAKEFUN_BOT_DIR);
  dirs.push(process.cwd());
  dirs.push(here);
  return unique(dirs);
}

/**
 * Find a repository file by name in the candidate directories and return
 * its full path, or null when it is in none of them.
 */
function findRepoFile(name: string): string | null {
  for (const dir of candidateInputDirs()) {
    const full = join(dir, name);
    if (existsSync(full) && statSync(full).isFile()) return full;
  }
  return null;
}

/**
 * The directory the program writes to: MAKEFUN_OUTPUT_DIR wins, then
 * MAKEFUN_BOT_DIR, then ./out. The output directory itself is never
 * chmodded — the grader may mount it read-only for the program's owner.
 */
function outputDir(): string {
  return (
    process.env.MAKEFUN_OUTPUT_DIR || process.env.MAKEFUN_BOT_DIR || join(process.cwd(), "out")
  );
}

// ---------------------------------------------------------------------------
// Validating the post address
// ---------------------------------------------------------------------------

interface PostAddress {
  /** The address exactly as written in POST.json. */
  raw: string;
  /** The handle from the address, as written. */
  handle: string;
  /** The numeric status id from the address. */
  statusId: string;
  /** The canonical form: https://x.com/<handle>/status/<id>. */
  canonical: string;
}

const X_HOSTS = new Set(["x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"]);

/** An X handle: 1-15 letters, digits or underscores. */
const HANDLE_PATTERN = /^[A-Za-z0-9_]{1,15}$/;

/** A status id: digits only, and not all zeroes. */
const STATUS_ID_PATTERN = /^[0-9]{1,19}$/;

/**
 * Parse and validate a post address from POST.json. Accepts the shapes the
 * bounty names — https://x.com/<handle>/status/<id>, the same on
 * twitter.com, www. or mobile. in front of either, or /i/web/status/<id> —
 * and rejects anything else: a non-X host, a missing or malformed handle,
 * a non-numeric status id, a profile or search URL, or a placeholder that
 * was never replaced with a real post.
 */
function parsePostUrl(raw: unknown): PostAddress {
  if (typeof raw !== "string" || raw.trim() === "") {
    fail("POST.json must hold an object with a non-empty string \"url\" field.");
  }
  const text = raw.trim();
  if (text.includes("<") || text.includes(">") || text.includes(" ")) {
    fail(`post url looks like a placeholder, not a real post address: ${text}`);
  }

  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    fail(`post url is not a valid URL: ${text}`);
  }
  if (parsed.protocol !== "https:") {
    fail(`post url must use https, got ${parsed.protocol}: ${text}`);
  }
  if (!X_HOSTS.has(parsed.hostname.toLowerCase())) {
    fail(`post url must be on x.com or twitter.com, got ${parsed.hostname}: ${text}`);
  }

  // Split the path into segments, dropping empty ones, so a trailing slash
  // or a doubled slash cannot smuggle a wrong segment in.
  const segments = parsed.pathname.split("/").filter((s) => s !== "");
  let handle = "";
  let statusId = "";

  if (segments.length === 3 && segments[0] === "i" && segments[1] === "web" && segments[2] === "status") {
    fail(`post url uses /i/web/status/ without a status id: ${text}`);
  }
  if (segments.length === 4 && segments[0] === "i" && segments[1] === "web" && segments[2] === "status") {
    // /i/web/status/<id> carries no handle, so the report could not name
    // the author: refuse it and ask for the handle form instead.
    fail(`post url uses /i/web/status/<id> with no handle; use https://x.com/<handle>/status/<id>: ${text}`);
  } else if (segments.length === 3 && segments[1] === "status") {
    handle = segments[0];
    statusId = segments[2];
  } else {
    fail(`post url is not a post address (expected /<handle>/status/<id>): ${text}`);
  }

  if (!HANDLE_PATTERN.test(handle)) {
    fail(`post handle is not a valid X handle: ${handle}`);
  }
  if (!STATUS_ID_PATTERN.test(statusId) || /^0+$/.test(statusId)) {
    fail(`post status id is not a numeric id: ${statusId}`);
  }

  return { raw: text, handle, statusId, canonical: `https://x.com/${handle}/status/${statusId}` };
}

// ---------------------------------------------------------------------------
// Inspecting the launch poster
// ---------------------------------------------------------------------------

interface PosterReport {
  file: string;
  present: boolean;
  bytes: number | null;
  format: string | null;
  width: number | null;
  height: number | null;
  bitDepth: number | null;
  colorType: number | null;
  checks: Record<string, boolean>;
  problems: string[];
}

/** The PNG signature: the first eight bytes of every PNG file. */
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A poster smaller than this is almost certainly a broken render. */
const MIN_POSTER_BYTES = 1024;

/** A poster narrower or shorter than this reads as a thumbnail on X. */
const MIN_POSTER_SIDE_PX = 400;

/**
 * Read a PNG's width, height, bit depth and colour type out of its IHDR
 * chunk: bytes 16-19 are the width and bytes 20-23 the height, both
 * big-endian, byte 24 the bit depth and byte 25 the colour type. Returns
 * null when the buffer is too short to hold an IHDR chunk at all.
 */
function readPngDimensions(bytes: Buffer): { width: number; height: number; bitDepth: number; colorType: number } | null {
  if (bytes.length < 26) return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), bitDepth: bytes[24], colorType: bytes[25] };
}

/**
 * Inspect the launch poster shipped in the repository. The checks are
 * deliberately modest — a real poster is a PNG of at least thumbnail size
 * with a sane aspect ratio — because the gate reads the media from the
 * post on X, not from here. A poster that is present but corrupt (wrong
 * magic bytes, unreadable dimensions) fails the run: shipping a broken
 * image alongside a live post is a defect worth stopping for. A poster
 * that is simply absent is reported and the run continues.
 */
function inspectPoster(): PosterReport {
  const report: PosterReport = {
    file: "launch-poster.png",
    present: false,
    bytes: null,
    format: null,
    width: null,
    height: null,
    bitDepth: null,
    colorType: null,
    checks: {},
    problems: [],
  };

  const path = findRepoFile("launch-poster.png") ?? findRepoFile("launch-poster.jpg");
  if (path === null) {
    report.problems.push("no launch-poster.png (or .jpg) found in the repository");
    report.checks.present = false;
    return report;
  }
  report.file = path.split("/").pop() ?? report.file;
  report.present = true;
  report.checks.present = true;

  const bytes = readFileSync(path);
  report.bytes = bytes.length;
  report.checks.nonEmpty = bytes.length >= MIN_POSTER_BYTES;
  if (bytes.length < MIN_POSTER_BYTES) {
    report.problems.push(`poster is only ${bytes.length} bytes, below ${MIN_POSTER_BYTES}`);
  }

  if (bytes.subarray(0, 8).equals(PNG_MAGIC)) {
    report.format = "png";
    report.checks.pngMagic = true;
    const dims = readPngDimensions(bytes);
    if (dims === null) {
      report.checks.dimensionsReadable = false;
      fail("launch-poster.png is too short to hold a PNG header — the file is corrupt.");
    }
    report.width = dims.width;
    report.height = dims.height;
    report.bitDepth = dims.bitDepth;
    report.colorType = dims.colorType;
    report.checks.dimensionsReadable = true;
    // A valid PNG only ever carries bit depths 1, 2, 4, 8 or 16 and colour
    // types 0 (greyscale), 2 (truecolour), 3 (indexed), 4 (greyscale+alpha)
    // or 6 (truecolour+alpha). Anything else means the IHDR was written
    // by something that is not a PNG encoder — or the file is damaged.
    report.checks.validIhdr = [1, 2, 4, 8, 16].includes(dims.bitDepth) && [0, 2, 3, 4, 6].includes(dims.colorType);
    if (!report.checks.validIhdr) {
      report.problems.push(`poster IHDR holds bit depth ${dims.bitDepth} and colour type ${dims.colorType}, neither a valid PNG value`);
    }
    report.checks.minSize = dims.width >= MIN_POSTER_SIDE_PX && dims.height >= MIN_POSTER_SIDE_PX;
    if (!report.checks.minSize) {
      report.problems.push(`poster is ${dims.width}x${dims.height}px, smaller than ${MIN_POSTER_SIDE_PX}px on a side`);
    }
    const ratio = dims.width / dims.height;
    report.checks.saneAspect = ratio >= 0.4 && ratio <= 2.5;
    if (!report.checks.saneAspect) {
      report.problems.push(`poster aspect ratio ${ratio.toFixed(2)} is outside 0.40–2.50`);
    }
  } else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    report.format = "jpeg";
    report.checks.jpegMagic = true;
    report.problems.push("poster is a JPEG; dimensions were not checked (PNG is preferred)");
  } else {
    report.format = "unknown";
    report.checks.knownFormat = false;
    fail("launch-poster.png is neither a PNG nor a JPEG — the file is corrupt or not an image.");
  }

  return report;
}

// ---------------------------------------------------------------------------
// The validation report
// ---------------------------------------------------------------------------

interface ValidationReport {
  format: string;
  post: {
    url: string;
    canonicalUrl: string;
    handle: string;
    statusId: string;
    checks: Record<string, boolean>;
  };
  poster: PosterReport;
  valid: boolean;
  problems: string[];
}

/**
 * Build the deterministic report written to post.validation.json. Every
 * field derives from the repository files alone, so two runs write the
 * same bytes. The report is advisory — the house reads the post itself —
 * but it proves, in the output, that the address was validated and the
 * poster inspected before the entry went in.
 */
function buildReport(address: PostAddress, poster: PosterReport): ValidationReport {
  const problems: string[] = [...poster.problems];
  const postChecks: Record<string, boolean> = {
    urlPresent: true,
    https: true,
    xHost: true,
    handleValid: HANDLE_PATTERN.test(address.handle),
    statusIdValid: STATUS_ID_PATTERN.test(address.statusId),
    canonicalMatches: address.raw === address.canonical,
  };
  const posterClean = poster.problems.filter((p) => !p.startsWith("poster is a JPEG")).length === 0;
  const valid = Object.values(postChecks).every(Boolean) && posterClean && poster.present;

  return {
    format: "makefun/post-validation/v1",
    post: {
      url: address.raw,
      canonicalUrl: address.canonical,
      handle: address.handle,
      statusId: address.statusId,
      checks: postChecks,
    },
    poster,
    valid,
    problems,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main(): void {
  const postPath = findRepoFile("POST.json");
  if (postPath === null) {
    fail("POST.json not found in MAKEFUN_INPUT_DIR, MAKEFUN_BOT_DIR, the working directory, or this file's directory.");
  }

  const postBytes = readFileSync(postPath);
  let postData: unknown;
  try {
    postData = JSON.parse(postBytes.toString("utf8"));
  } catch {
    fail("POST.json is not valid JSON.");
  }
  if (typeof postData !== "object" || postData === null || Array.isArray(postData)) {
    fail("POST.json must hold a JSON object, e.g. {\"url\": \"https://x.com/<handle>/status/<id>\"}.");
  }
  const record = postData as Record<string, unknown>;
  if (typeof record.url !== "string") {
    fail("POST.json must hold a string \"url\" field naming the X post.");
  }
  const extraKeys = Object.keys(record).filter((k) => k !== "url");
  if (extraKeys.length > 0) {
    console.error(`main.ts: warning: POST.json holds unexpected keys (ignored): ${extraKeys.join(", ")}`);
  }

  const address = parsePostUrl(record.url);
  const poster = inspectPoster();
  const report = buildReport(address, poster);

  const out = outputDir();
  mkdirSync(out, { recursive: true });
  // Copy POST.json byte-for-byte: the gate reads exactly what the
  // repository holds, and a byte-identical copy cannot drift from it.
  writeFileSync(join(out, "POST.json"), postBytes);
  // The report is written with a fixed key order and a trailing newline,
  // so repeated runs produce identical bytes.
  writeFileSync(join(out, "post.validation.json"), `${JSON.stringify(report, null, 2)}\n`);

  const posterSummary = poster.present
    ? `poster ${poster.file} ${poster.width}x${poster.height}px, bit depth ${poster.bitDepth}, ${poster.bytes} bytes`
    : "no poster found in the repository";
  if (report.valid) {
    console.log(`main.ts: OK ${address.canonical} — ${posterSummary}`);
  } else {
    console.log(`main.ts: OK ${address.canonical} — validation warnings: ${report.problems.join("; ")}`);
  }
}

main();
