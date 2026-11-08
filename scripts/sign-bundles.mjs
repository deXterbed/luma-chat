#!/usr/bin/env node
// Re-signs the installers the last `npm run build` left in tauri/target/release/bundle,
// without repeating the Rust compile or the bundler. `signer sign` goes through the same
// `updater_signature::sign_file` helper the bundler calls, so these are the `.sig` files
// the updater expects — same base64 shape, same "timestamp/file" trusted comment.
//
// The key still has to exist: TAURI_SIGNING_PRIVATE_KEY (as a path) or ~/.tauri/luma.key.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = process.cwd();
const bundleDir = join(root, "tauri", "target", "release", "bundle");
const cli = join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");

// The package types `sign_updaters` in tauri-cli's bundle.rs signs.
const artifactsByPlatform = {
  win32: [
    ["msi", ".msi"],
    ["nsis", ".exe"],
  ],
  darwin: [["macos", ".tar.gz"]],
  linux: [
    ["appimage", ".AppImage"],
    ["deb", ".deb"],
    ["rpm", ".rpm"],
  ],
};

const fromEnv = process.env.TAURI_SIGNING_PRIVATE_KEY;
const keyPath = fromEnv && existsSync(fromEnv) ? fromEnv : join(homedir(), ".tauri", "luma.key");
if (!existsSync(keyPath)) {
  console.error(`No signing key at ${keyPath}.`);
  console.error("Point TAURI_SIGNING_PRIVATE_KEY at the key file, or keep it at ~/.tauri/luma.key.");
  process.exit(1);
}

const artifacts = [];
for (const [dir, extension] of artifactsByPlatform[process.platform] ?? []) {
  const path = join(bundleDir, dir);
  if (!existsSync(path)) continue;
  for (const file of readdirSync(path)) {
    if (file.endsWith(extension)) artifacts.push(join(path, file));
  }
}

if (artifacts.length === 0) {
  console.error(`No installers under ${bundleDir}. Run \`npm run build\` first.`);
  process.exit(1);
}

// `signer sign` binds TAURI_SIGNING_PRIVATE_KEY to the key *contents*, so a persisted
// path there fails to decode and also conflicts with -f. Strip it and be explicit.
const env = { ...process.env };
delete env.TAURI_SIGNING_PRIVATE_KEY;

for (const artifact of artifacts) {
  execFileSync(process.execPath, [cli, "signer", "sign", "-f", keyPath, "-p", "", artifact], {
    env,
    stdio: ["ignore", "ignore", "inherit"],
  });
  console.log(`Signed ${artifact}`);
}
