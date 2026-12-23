import { readFileSync } from "node:fs";
import {
  evaluateMutation,
  type MutationIntent,
  type PolicyMandate,
  type WorkspaceState,
} from "./policy";

const DEMO_MANDATE: PolicyMandate = {
  maxDailySpendUsd: 25_000,
  maxSingleStepIncreasePct: 25,
  maxAllowedCpaUsd: 40,
  minAllowedRoas: 1.0,
  minExperimentRuntimeDays: 14,
  minSampleSizePerArm: 1_000,
  maxPValue: 0.05,
  minRelativeLiftPct: 5,
};

const DEMO_STATE: WorkspaceState = {
  campaigns: [
    {
      id: "cmp-search-core",
      name: "Search — High-Intent Core",
      channel: "google_search",
      dailyBudgetUsd: 10_000,
      trailing7dSpendUsd: 68_000,
      trailing7dConversions: 2_125, // $32.00 CPA
      trailing7dRevenueUsd: 88_400, // 1.30x ROAS
    },
    {
      id: "cmp-video-broad",
      name: "Video — Broad Prospecting",
      channel: "youtube",
      dailyBudgetUsd: 12_000,
      trailing7dSpendUsd: 84_000,
      trailing7dConversions: 1_680, // $50.00 CPA (exceeds $40 cap)
      trailing7dRevenueUsd: 71_400, // 0.85x ROAS (below 1.0x floor)
    },
  ],
  activeExperiments: [
    {
      id: "exp-pricing-hero",
      name: "Onboarding Quickstart vs. Pricing Hero",
      channel: "web",
      surface: "pricing_lp",
      startedAtIso: "2026-12-10T00:00:00Z",
    },
  ],
};

function runDemo(): void {
  const scenarios: Array<{ title: string; intent: MutationIntent }> = [
    {
      title: "1) Agent proposes +140% budget spike on high-CPA video campaign",
      intent: {
        action: "budget_change",
        campaignId: "cmp-video-broad",
        newDailyBudgetUsd: 28_800,
        rationale: "CTR spiked yesterday; double down on broad video.",
      },
    },
    {
      title: "2) Agent proposes overlapping experiment on locked pricing surface",
      intent: {
        action: "start_experiment",
        experimentId: "exp-cta-color",
        channel: "web",
        surface: "pricing_lp",
        rationale: "Test new CTA copy on pricing page.",
      },
    },
    {
      title: "3) Agent attempts to call A/B winner after 3 days (underpowered)",
      intent: {
        action: "declare_experiment_winner",
        experimentId: "exp-quickstart-v2",
        runtimeDays: 3,
        controlVisitors: 180,
        controlConversions: 14,
        variantVisitors: 180,
        variantConversions: 20,
        rationale: "Variant is up +42% relative conversion rate.",
      },
    },
    {
      title: "4) Agent proposes compliant +15% scale step on healthy search campaign",
      intent: {
        action: "budget_change",
        campaignId: "cmp-search-core",
        newDailyBudgetUsd: 11_500,
        rationale: "Trailing 7d CPA is $32.00 (<$40) at 1.30x ROAS; scale +15%.",
      },
    },
  ];

  let blocked = 0;
  let approved = 0;

  console.log("=== growth-agent-guardrails :: deterministic Layer-1 policy demo ===\n");
  for (const s of scenarios) {
    const receipt = evaluateMutation(DEMO_MANDATE, DEMO_STATE, s.intent);
    if (receipt.decision === "BLOCKED") blocked += 1;
    else approved += 1;

    console.log(`${s.title}`);
    console.log(`  Decision : ${receipt.decision}  (receipt=${receipt.receiptHash})`);
    if (receipt.stats) {
      console.log(
        `  Stats    : lift=+${receipt.stats.relativeLiftPct.toFixed(1)}%, p=${receipt.stats.pValue.toFixed(4)}`,
      );
    }
    if (receipt.violations.length > 0) {
      for (const v of receipt.violations) {
        console.log(`  [BLOCK]  ${v.code}: ${v.message}`);
      }
    } else {
      console.log(`  [PASS]   checks=${receipt.checksPassed.join(", ")}`);
    }
    console.log("");
  }

  console.log(`Summary: ${blocked} blocked, ${approved} approved, 0 unverified mutations executed.`);
}

function getArg(flag: string, args: string[]): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

function runCheck(args: string[]): void {
  const mandatePath = getArg("--mandate", args);
  const statePath = getArg("--state", args);
  const intentPath = getArg("--intent", args);

  if (!mandatePath || !statePath || !intentPath) {
    console.error("Usage: bun run check --mandate <file> --state <file> --intent <file>");
    process.exit(1);
  }

  const mandate = JSON.parse(readFileSync(mandatePath, "utf8")) as PolicyMandate;
  const state = JSON.parse(readFileSync(statePath, "utf8")) as WorkspaceState;
  const intent = JSON.parse(readFileSync(intentPath, "utf8")) as MutationIntent;

  const receipt = evaluateMutation(mandate, state, intent);
  console.log(JSON.stringify(receipt, null, 2));
  process.exit(receipt.decision === "APPROVED" ? 0 : 2);
}

const [command, ...rest] = process.argv.slice(2);
if (command === "check") {
  runCheck(rest);
} else {
  runDemo();
}
