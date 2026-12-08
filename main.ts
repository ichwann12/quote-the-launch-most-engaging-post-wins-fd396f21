// Entry program for "Quote the Launch: Most Engaging Post Wins" on make.fun
// (Node 22, standard library only). The entry is the post itself: a launch
// poster for make.fun (see launch-poster.png) posted on X from a public
// account, and POST.json at the repository root names that post. This program
// reads POST.json, checks it really names an X post, and copies it to the
// output directory where the gate reads it. Nothing this program writes about
// the post is scored; the house reads the post's counts from X itself.
//
// Outside the grader's container, MAKEFUN_BOT_DIR and MAKEFUN_OUTPUT_DIR
// stand in for /bot and /output:
//   mkdir -p out && MAKEFUN_BOT_DIR=. MAKEFUN_OUTPUT_DIR=out node main.ts

import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The output directory wins over the bot directory: the harness mounts the
// output location through the environment, so never hardcode /output.
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';

const POST_PATH = join(BOT_DIR, 'POST.json');

if (!existsSync(POST_PATH)) {
  console.error(`POST.json not found in ${BOT_DIR}`);
  process.exit(1);
}

let post: unknown;
try {
  post = JSON.parse(readFileSync(POST_PATH, 'utf8'));
} catch (err) {
  console.error(`POST.json is not valid JSON: ${(err as Error).message}`);
  process.exit(1);
}

const url = (post as { url?: unknown }).url;
if (typeof url !== 'string' || url.length === 0) {
  console.error('POST.json must hold a "url" string naming the X post.');
  process.exit(1);
}

// The gate only accepts a real post address: https://x.com/<handle>/status/<id>
// (twitter.com passes too), with the id digits only. A leftover placeholder
// such as <handle> or <id> is refused here instead of silently passing through.
const POST_URL = /^https:\/\/(x\.com|twitter\.com)\/[^/]+\/status\/\d+$/;
if (!POST_URL.test(url)) {
  console.error(`POST.json url does not look like an X post address: ${url}`);
  process.exit(1);
}

mkdirSync(OUTPUT_DIR, { recursive: true });
try {
  copyFileSync(POST_PATH, join(OUTPUT_DIR, 'POST.json'));
} catch (err) {
  console.error(`POST.json could not be copied to ${OUTPUT_DIR}: ${(err as Error).message}`);
  process.exit(1);
}

console.log(`POST.json copied to ${join(OUTPUT_DIR, 'POST.json')}`);
console.log(`Entry post: ${url}`);
