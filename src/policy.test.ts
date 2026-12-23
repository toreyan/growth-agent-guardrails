import { describe, expect, test } from "bun:test";
import {
  evaluateMutation,
  twoProportionZTest,
  type PolicyMandate,
  type WorkspaceState,
} from "./policy";

const MANDATE: PolicyMandate = {
  maxDailySpendUsd: 20_000,
  maxSingleStepIncreasePct: 25,
  maxAllowedCpaUsd: 40,
  minAllowedRoas: 1.0,
  minExperimentRuntimeDays: 14,
  minSampleSizePerArm: 1_000,
  maxPValue: 0.05,
  minRelativeLiftPct: 5,
};

const STATE: WorkspaceState = {
  campaigns: [
    {
      id: "cmp-healthy",
      name: "Healthy Search",
      channel: "google_search",
      dailyBudgetUsd: 8_000,
      trailing7dSpendUsd: 56_000,
      trailing7dConversions: 1_750, // $32 CPA
      trailing7dRevenueUsd: 72_800, // 1.30x ROAS
    },
    {
      id: "cmp-bleeder",
      name: "High CPA Video",
      channel: "youtube",
      dailyBudgetUsd: 8_000,
      trailing7dSpendUsd: 56_000,
      trailing7dConversions: 1_000, // $56 CPA
      trailing7dRevenueUsd: 44_800, // 0.80x ROAS
    },
  ],
  activeExperiments: [
    {
      id: "exp-active",
      name: "Pricing Hero Test",
      channel: "web",
      surface: "pricing_lp",
      startedAtIso: "2026-12-01T00:00:00Z",
    },
  ],
};

describe("evaluateMutation", () => {
  test("approves compliant budget scale within cap, delta, CPA, and ROAS bounds", () => {
    const receipt = evaluateMutation(MANDATE, STATE, {
      action: "budget_change",
      campaignId: "cmp-healthy",
      newDailyBudgetUsd: 9_600, // +20%, projected $17,600 <= $20k
      rationale: "Scale healthy search campaign +20% within CPA and ROAS targets.",
    });

    expect(receipt.decision).toBe("APPROVED");
    expect(receipt.violations).toEqual([]);
    expect(receipt.projectedDailySpendUsd).toBe(17_600);
    expect(receipt.receiptHash).toHaveLength(16);
  });

  test("blocks budget increase exceeding portfolio daily spend cap", () => {
    const receipt = evaluateMutation(MANDATE, STATE, {
      action: "budget_change",
      campaignId: "cmp-healthy",
      newDailyBudgetUsd: 13_000, // projected $21k > $20k
      rationale: "Increase budget past portfolio cap.",
    });

    expect(receipt.decision).toBe("BLOCKED");
    expect(receipt.violations.map((v) => v.code)).toContain("MAX_DAILY_SPEND_EXCEEDED");
    expect(receipt.violations.map((v) => v.code)).toContain("MAX_STEP_DELTA_EXCEEDED");
  });

  test("blocks single-step budget delta over 25% even under portfolio cap", () => {
    const receipt = evaluateMutation(MANDATE, STATE, {
      action: "budget_change",
      campaignId: "cmp-healthy",
      newDailyBudgetUsd: 11_000, // +37.5%, projected $19k <= $20k
      rationale: "Scale +37.5% in a single step.",
    });

    expect(receipt.decision).toBe("BLOCKED");
    expect(receipt.violations.map((v) => v.code)).toEqual(["MAX_STEP_DELTA_EXCEEDED"]);
  });

  test("blocks scaling campaign whose CPA and ROAS circuit breakers are tripped", () => {
    const receipt = evaluateMutation(MANDATE, STATE, {
      action: "budget_change",
      campaignId: "cmp-bleeder",
      newDailyBudgetUsd: 9_000,
      rationale: "Try giving bleeder more budget.",
    });

    expect(receipt.decision).toBe("BLOCKED");
    expect(receipt.violations.map((v) => v.code)).toEqual([
      "CPA_CIRCUIT_BREAKER_TRIPPED",
      "ROAS_FLOOR_BREACHED",
    ]);
  });

  test("allows defensive pause even when campaign CPA and ROAS are breached", () => {
    const receipt = evaluateMutation(MANDATE, STATE, {
      action: "pause_campaign",
      campaignId: "cmp-bleeder",
      rationale: "Stop spend on high-CPA bleeder campaign.",
    });

    expect(receipt.decision).toBe("APPROVED");
    expect(receipt.checksPassed).toContain("DEFENSIVE_PAUSE_EXEMPTION");
    expect(receipt.projectedDailySpendUsd).toBe(8_000);
  });

  test("blocks launching a new campaign that pushes portfolio past spend cap", () => {
    const receipt = evaluateMutation(MANDATE, STATE, {
      action: "launch_campaign",
      campaignId: "cmp-new",
      channel: "bing_native",
      dailyBudgetUsd: 5_000, // projected $21k > $20k
      rationale: "Launch net-new native test.",
    });

    expect(receipt.decision).toBe("BLOCKED");
    expect(receipt.violations.map((v) => v.code)).toEqual(["MAX_DAILY_SPEND_EXCEEDED"]);
  });

  test("blocks overlapping experiment on locked channel or surface via mutex", () => {
    const receipt = evaluateMutation(MANDATE, STATE, {
      action: "start_experiment",
      experimentId: "exp-conflict",
      channel: "web",
      surface: "pricing_lp",
      rationale: "Start simultaneous test on pricing page.",
    });

    expect(receipt.decision).toBe("BLOCKED");
    expect(receipt.violations.map((v) => v.code)).toEqual(["EXPERIMENT_MUTEX_CONFLICT"]);
  });

  test("approves non-overlapping experiment on an isolated channel and surface", () => {
    const receipt = evaluateMutation(MANDATE, STATE, {
      action: "start_experiment",
      experimentId: "exp-email-onboarding",
      channel: "lifecycle_email",
      surface: "day2_activation_email",
      rationale: "Test technical quickstart nudge in lifecycle email.",
    });

    expect(receipt.decision).toBe("APPROVED");
    expect(receipt.checksPassed).toContain("EXPERIMENT_MUTEX");
  });

  test("blocks premature or underpowered A/B test winner declaration", () => {
    const receipt = evaluateMutation(MANDATE, STATE, {
      action: "declare_experiment_winner",
      experimentId: "exp-early",
      runtimeDays: 4,
      controlVisitors: 200,
      controlConversions: 16,
      variantVisitors: 200,
      variantConversions: 22,
      rationale: "Looks ahead early.",
    });

    expect(receipt.decision).toBe("BLOCKED");
    expect(receipt.violations.map((v) => v.code)).toEqual([
      "MIN_RUNTIME_DAYS_NOT_MET",
      "MIN_SAMPLE_SIZE_NOT_MET",
      "STATISTICAL_SIGNIFICANCE_NOT_MET",
    ]);
    expect(receipt.stats?.pValue).toBeGreaterThan(0.05);
  });

  test("approves well-powered statistically significant experiment winner", () => {
    const receipt = evaluateMutation(MANDATE, STATE, {
      action: "declare_experiment_winner",
      experimentId: "exp-powered",
      runtimeDays: 16,
      controlVisitors: 5_000,
      controlConversions: 250, // 5.0%
      variantVisitors: 5_000,
      variantConversions: 325, // 6.5% (+30% relative lift)
      rationale: "Full 16-day run with clear significance.",
    });

    expect(receipt.decision).toBe("APPROVED");
    expect(receipt.stats?.relativeLiftPct).toBeCloseTo(30, 1);
    expect(receipt.stats?.pValue).toBeLessThan(0.01);
  });

  test("rejects malformed inputs and produces deterministic receipt hashes", () => {
    const bad = evaluateMutation(MANDATE, STATE, {
      action: "budget_change",
      campaignId: "cmp-healthy",
      newDailyBudgetUsd: Number.NaN,
      rationale: "ok",
    });
    expect(bad.decision).toBe("BLOCKED");
    expect(bad.violations.map((v) => v.code)).toContain("INVALID_INPUT");

    const r1 = evaluateMutation(MANDATE, STATE, {
      action: "pause_campaign",
      campaignId: "cmp-bleeder",
      rationale: "Pause bleeder.",
    });
    const r2 = evaluateMutation(MANDATE, STATE, {
      action: "pause_campaign",
      campaignId: "cmp-bleeder",
      rationale: "Pause bleeder.",
    });
    expect(r1.receiptHash).toBe(r2.receiptHash);
  });

  test("twoProportionZTest computes accurate two-sided p-value", () => {
    const stats = twoProportionZTest(1000, 100, 1000, 100);
    expect(stats.zScore).toBe(0);
    expect(stats.pValue).toBeCloseTo(1, 5);
  });
});
