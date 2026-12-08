import { appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

// Keep this with the shared project, so downstream forks need no configuration.
export const UPSTREAM_REPOSITORY = "Unknown-ai-game/ro-survivors-github-page";

function isDocumentationPath(path) {
  if (typeof path !== "string" || path.split("/").some(part => !part || part === "." || part === "..")) return false;
  return /^[^/]+\.md$/i.test(path)
    || /^(?:README|LICENSE|LICENCE)(?:\.(?:rst|txt))?$/i.test(path)
    || /^docs\/.+\.(?:md|mdx|rst|txt|adoc|png|jpe?g|gif|svg|webp|avif|pdf)$/is.test(path);
}

// PR checkout is GitHub's synthetic merge commit. Its first parent is the base,
// so the diff includes the entire PR, not just the head's most recent commit.
export function pullRequestFiles(cwd = process.cwd()) {
  try {
    execFileSync("git", ["rev-parse", "--verify", "HEAD^2"], { cwd, stdio: "pipe" });
    return execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD"], {
      cwd, encoding: "utf8", stdio: "pipe",
    }).split("\0").filter(Boolean);
  } catch {
    console.warn("PR file comparison unavailable; keeping full tests enabled.");
    return null;
  }
}

export function ciPolicy({ repository, eventName, ref, defaultBranch = "main", publicationBranch = "", skipFullTests = false, changedFiles = null, gameChanged = null }) {
  const upstream = repository.toLowerCase() === UPSTREAM_REPOSITORY.toLowerCase();
  const defaultRef = ref === `refs/heads/${defaultBranch}`;
  const publicationRef = upstream ? defaultRef : ref === `refs/heads/${publicationBranch || "published"}`;
  const eligible = eventName === "pull_request" || eventName === "workflow_dispatch"
    || (eventName === "push" && (defaultRef || publicationRef));
  const fastDeployment = eventName === "workflow_dispatch" && defaultRef && skipFullTests === true;
  const documentationPR = eventName === "pull_request" && Array.isArray(changedFiles)
    && changedFiles.length > 0 && changedFiles.every(isDocumentationPath);
  return {
    fullTests: eligible && upstream && !fastDeployment && !documentationPR
      && (eventName === "pull_request" || gameChanged !== false),
    deploy: eligible && publicationRef && eventName !== "pull_request" && gameChanged === true
      && (!upstream || eventName === "workflow_dispatch"),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const policy = ciPolicy({
    repository: process.env.RO_CI_REPOSITORY ?? "",
    eventName: process.env.RO_CI_EVENT_NAME ?? "",
    ref: process.env.RO_CI_REF ?? "",
    defaultBranch: process.env.RO_CI_DEFAULT_BRANCH ?? "main",
    publicationBranch: process.env.RO_CI_DEPLOY_BRANCH ?? "",
    skipFullTests: process.env.RO_CI_SKIP_FULL_TESTS === "true",
    changedFiles: process.env.RO_CI_EVENT_NAME === "pull_request" ? pullRequestFiles() : null,
    gameChanged: process.env.RO_CI_GAME_CHANGED === "true" ? true : process.env.RO_CI_GAME_CHANGED === "false" ? false : null,
  });
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT,
      `full_tests=${policy.fullTests}\ndeploy=${policy.deploy}\n`);
  }
  console.log(`CI plan: ${policy.fullTests ? "full tests" : "lightweight checks"}; deployment ${policy.deploy ? "enabled" : "disabled"}.`);
}
