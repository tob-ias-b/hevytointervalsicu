import { readFile } from "node:fs/promises";

try {
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const pinnedVersion = packageJson.dependencies?.oauth4webapi;
  if (typeof pinnedVersion !== "string" || !/^\d+\.\d+\.\d+$/.test(pinnedVersion)) {
    throw new Error("could not determine an exact pinned version");
  }

  const response = await fetch("https://registry.npmjs.org/oauth4webapi/latest", {
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) {
    throw new Error(`npm registry returned HTTP ${response.status}`);
  }

  const { version: latestVersion } = await response.json();
  if (typeof latestVersion !== "string" || !/^\d+\.\d+\.\d+$/.test(latestVersion)) {
    throw new Error("npm registry response did not contain a stable semantic version");
  }

  const pinnedParts = pinnedVersion.split(".").map(Number);
  const latestParts = latestVersion.split(".").map(Number);
  const comparison = latestParts.findIndex((part, index) => part !== pinnedParts[index]);
  if (comparison !== -1 && latestParts[comparison] > pinnedParts[comparison]) {
    console.log(
      `::warning::oauth4webapi latest is ${latestVersion}; the build is pinned to ${pinnedVersion}. Review whether to update.`
    );
  } else if (comparison === -1) {
    console.log(`oauth4webapi is up to date at ${pinnedVersion}.`);
  } else {
    console.log(`oauth4webapi latest (${latestVersion}) is not newer than the pinned ${pinnedVersion}.`);
  }
} catch (error) {
  console.log(`::warning::Could not check the latest oauth4webapi version: ${String(error)}`);
}
