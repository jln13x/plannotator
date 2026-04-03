/**
 * Review-only CLI entrypoint.
 *
 * Opens the standalone review UI for:
 * - local workspace diffs
 * - staged changes
 * - explicit git refs/ranges
 * - GitHub/GitLab pull/merge request URLs
 */

import {
  startReviewServer,
  handleReviewServerReady,
} from "@plannotator/server/review";
import { type DiffType, getVcsContext, runVcsDiff } from "@plannotator/server/vcs";
import {
  parsePRUrl,
  checkPRAuth,
  fetchPR,
  getCliInstallUrl,
  getCliName,
  getDisplayRepo,
  getMRLabel,
  getMRNumberLabel,
} from "@plannotator/server/pr";
import { writeRemoteShareLink } from "@plannotator/server/share-url";
import { detectProjectName } from "@plannotator/server/project";
import { registerSession, unregisterSession } from "@plannotator/server/sessions";
import type { Origin } from "@plannotator/shared/agents";

// Embed the built HTML at compile time.
// @ts-ignore - Bun import attribute for text
import indexHtml from "../dist/index.html" with { type: "text" };

const htmlContent = indexHtml as unknown as string;

const USAGE = `Usage:
  bun run --cwd apps/review serve
  bun run --cwd apps/review serve --staged
  bun run --cwd apps/review serve main..HEAD
  bun run --cwd apps/review serve https://github.com/owner/repo/pull/123

Options:
  --staged        Review staged changes
  --no-open       Do not open the browser automatically
  --browser NAME  Override the browser executable/app
  --help          Show this help`;

const args = process.argv.slice(2);
const browserIdx = args.indexOf("--browser");
if (browserIdx !== -1 && args[browserIdx + 1]) {
  process.env.PLANNOTATOR_BROWSER = args[browserIdx + 1];
  args.splice(browserIdx, 2);
}

if (args.includes("--help")) {
  console.log(USAGE);
  process.exit(0);
}

const openBrowser = !args.includes("--no-open");
const filteredArgs = args.filter((arg) => arg !== "--no-open");
const isStaged = filteredArgs.includes("--staged");
const positionalArgs = filteredArgs.filter((arg) => arg !== "--staged");
const firstArg = positionalArgs[0];
const isPRMode = !!firstArg && /^(https?:)\/\//.test(firstArg);

const detectedOrigin: Origin | undefined =
  process.env.CODEX_THREAD_ID ? "codex" :
  process.env.COPILOT_CLI ? "copilot-cli" :
  process.env.OPENCODE ? "opencode" :
  process.env.PI_SESSION_ID ? "pi" :
  process.env.GEMINI_CLI ? "gemini-cli" :
  undefined;

process.on("exit", () => unregisterSession());

const sharingEnabled = process.env.PLANNOTATOR_SHARE !== "disabled";
const shareBaseUrl = process.env.PLANNOTATOR_SHARE_URL || undefined;

async function runExplicitGitDiff(gitRef: string, cwd?: string): Promise<{
  patch: string;
  label: string;
  error?: string;
}> {
  const proc = Bun.spawn(["git", "diff", "--no-ext-diff", gitRef], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  return {
    patch: stdout,
    label: gitRef,
    ...(exitCode !== 0 && { error: stderr.trim() || `git diff ${gitRef} failed` }),
  };
}

let rawPatch: string;
let gitRef: string;
let diffError: string | undefined;
let gitContext: Awaited<ReturnType<typeof getVcsContext>> | undefined;
let prMetadata: Awaited<ReturnType<typeof fetchPR>>["metadata"] | undefined;
let initialDiffType: DiffType | undefined;

if (isPRMode) {
  const prRef = parsePRUrl(firstArg);
  if (!prRef) {
    console.error(`Invalid PR or MR URL: ${firstArg}`);
    process.exit(1);
  }

  const cliName = getCliName(prRef);
  const cliUrl = getCliInstallUrl(prRef);

  try {
    await checkPRAuth(prRef);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("not found") || message.includes("ENOENT")) {
      console.error(`${cliName} is not installed. Install it from ${cliUrl}`);
    } else {
      console.error(message);
    }
    process.exit(1);
  }

  console.error(`Fetching ${getMRLabel(prRef)} ${getMRNumberLabel(prRef)} from ${getDisplayRepo(prRef)}...`);
  try {
    const pr = await fetchPR(prRef);
    rawPatch = pr.rawPatch;
    gitRef = `${getMRLabel(prRef)} ${getMRNumberLabel(prRef)}`;
    prMetadata = pr.metadata;
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Failed to fetch pull request");
    process.exit(1);
  }
} else {
  gitContext = await getVcsContext();
  initialDiffType = isStaged
    ? "staged"
    : gitContext.vcsType === "p4"
      ? "p4-default"
      : "uncommitted";

  const explicitRef = positionalArgs.join(" ").trim();
  const diffResult = explicitRef
    ? gitContext.vcsType === "p4"
      ? {
          patch: "",
          label: explicitRef,
          error: "Explicit ref diffs are only supported for Git repositories.",
        }
      : await runExplicitGitDiff(explicitRef, gitContext.cwd)
    : await runVcsDiff(initialDiffType, gitContext.defaultBranch);

  rawPatch = diffResult.patch;
  gitRef = diffResult.label;
  diffError = diffResult.error;
}

const project = (await detectProjectName()) ?? "_unknown";
const server = await startReviewServer({
  rawPatch,
  gitRef,
  error: diffError,
  origin: detectedOrigin,
  diffType: isPRMode ? undefined : (initialDiffType ?? "uncommitted"),
  gitContext,
  prMetadata,
  sharingEnabled,
  shareBaseUrl,
  htmlContent,
  onReady: async (url, isRemote, port) => {
    if (openBrowser) {
      await handleReviewServerReady(url, isRemote, port);
    } else {
      console.error(`Review ready at ${url}`);
    }

    if (isRemote && sharingEnabled && rawPatch) {
      await writeRemoteShareLink(rawPatch, shareBaseUrl, "review changes", "diff only").catch(() => {});
    }
  },
});

registerSession({
  pid: process.pid,
  port: server.port,
  url: server.url,
  mode: "review",
  project,
  startedAt: new Date().toISOString(),
  label: isPRMode
    ? `${getMRLabel(prMetadata!).toLowerCase()}-review-${getDisplayRepo(prMetadata!)}${getMRNumberLabel(prMetadata!)}`
    : `review-${project}`,
});

const result = await server.waitForDecision();
await Bun.sleep(500);
server.stop();

console.log(JSON.stringify({
  approved: result.approved,
  feedback: result.feedback,
  annotations: result.annotations,
  agentSwitch: result.agentSwitch,
  gitRef,
}, null, 2));
