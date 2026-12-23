import { createHash } from "node:crypto";

export interface PolicyMandate {
  maxDailySpendUsd: number;
  maxSingleStepIncreasePct: number;
  maxAllowedCpaUsd: number;
  minAllowedRoas: number;
  minExperimentRuntimeDays: number;
  minSampleSizePerArm: number;
  maxPValue: number;
  minRelativeLiftPct: number;
}

export interface CampaignSnapshot {
  id: string;
  name: string;
  channel: string;
  dailyBudgetUsd: number;
  trailing7dSpendUsd: number;
  trailing7dConversions: number;
  trailing7dRevenueUsd: number;
}

export interface ActiveExperiment {
  id: string;
  name: string;
  channel: string;
  surface: string;
  startedAtIso: string;
}

export interface WorkspaceState {
  campaigns: CampaignSnapshot[];
  activeExperiments: ActiveExperiment[];
}

export type MutationIntent =
  | {
      action: "budget_change";
      campaignId: string;
      newDailyBudgetUsd: number;
      rationale: string;
    }
  | {
      action: "launch_campaign";
      campaignId: string;
      channel: string;
      dailyBudgetUsd: number;
      rationale: string;
    }
  | {
      action: "pause_campaign";
      campaignId: string;
      rationale: string;
    }
  | {
      action: "start_experiment";
      experimentId: string;
      channel: string;
      surface: string;
      rationale: string;
    }
  | {
      action: "declare_experiment_winner";
      experimentId: string;
      runtimeDays: number;
      controlVisitors: number;
      controlConversions: number;
      variantVisitors: number;
      variantConversions: number;
      rationale: string;
    };

export type ViolationCode =
  | "INVALID_INPUT"
  | "UNKNOWN_CAMPAIGN"
  | "MAX_DAILY_SPEND_EXCEEDED"
  | "MAX_STEP_DELTA_EXCEEDED"
  | "CPA_CIRCUIT_BREAKER_TRIPPED"
  | "ROAS_FLOOR_BREACHED"
  | "EXPERIMENT_MUTEX_CONFLICT"
  | "MIN_RUNTIME_DAYS_NOT_MET"
  | "MIN_SAMPLE_SIZE_NOT_MET"
  | "STATISTICAL_SIGNIFICANCE_NOT_MET";

export interface PolicyViolation {
  code: ViolationCode;
  message: string;
}

export interface ExperimentStats {
  controlRate: number;
  variantRate: number;
  relativeLiftPct: number;
  zScore: number;
  pValue: number;
}

export interface PolicyReceipt {
  decision: "APPROVED" | "BLOCKED";
  action: MutationIntent["action"] | "unknown";
  checksPassed: string[];
  violations: PolicyViolation[];
  projectedDailySpendUsd?: number;
  stats?: ExperimentStats;
  receiptHash: string;
}

function isFiniteNonNegative(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
}

function isFinitePositive(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n > 0;
}

/** Complementary error function approximation (Abramowitz & Stegun 7.1.26). */
function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t *
                                  (1.48851587 +
                                    t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? r : 2 - r;
}

/** Two-proportion two-sided z-test used for experiment winner gates. */
export function twoProportionZTest(
  controlVisitors: number,
  controlConversions: number,
  variantVisitors: number,
  variantConversions: number,
): ExperimentStats {
  const p1 = controlConversions / controlVisitors;
  const p2 = variantConversions / variantVisitors;
  const pooled =
    (controlConversions + variantConversions) /
    (controlVisitors + variantVisitors);
  const se = Math.sqrt(
    pooled * (1 - pooled) * (1 / controlVisitors + 1 / variantVisitors),
  );
  const zScore = se === 0 ? 0 : (p2 - p1) / se;
  const pValue = se === 0 ? 1 : Math.min(1, Math.max(0, erfc(Math.abs(zScore) / Math.SQRT2)));
  const relativeLiftPct = p1 === 0 ? (p2 > 0 ? Infinity : 0) : ((p2 - p1) / p1) * 100;

  return {
    controlRate: p1,
    variantRate: p2,
    relativeLiftPct,
    zScore,
    pValue,
  };
}

function canonicalStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalStringify).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function buildReceipt(
  mandate: PolicyMandate,
  intent: unknown,
  action: PolicyReceipt["action"],
  checksPassed: string[],
  violations: PolicyViolation[],
  projectedDailySpendUsd?: number,
  stats?: ExperimentStats,
): PolicyReceipt {
  const decision: PolicyReceipt["decision"] =
    violations.length === 0 ? "APPROVED" : "BLOCKED";
  const payload = {
    decision,
    action,
    checksPassed,
    violations,
    projectedDailySpendUsd,
    stats,
    mandate,
    intent,
  };
  const receiptHash = createHash("sha256")
    .update(canonicalStringify(payload))
    .digest("hex")
    .slice(0, 16);

  return {
    decision,
    action,
    checksPassed,
    violations,
    ...(projectedDailySpendUsd !== undefined ? { projectedDailySpendUsd } : {}),
    ...(stats !== undefined ? { stats } : {}),
    receiptHash,
  };
}

function validateMandate(mandate: PolicyMandate): PolicyViolation[] {
  const issues: PolicyViolation[] = [];
  if (
    !isFinitePositive(mandate.maxDailySpendUsd) ||
    !isFiniteNonNegative(mandate.maxSingleStepIncreasePct) ||
    !isFinitePositive(mandate.maxAllowedCpaUsd) ||
    !isFiniteNonNegative(mandate.minAllowedRoas) ||
    !isFiniteNonNegative(mandate.minExperimentRuntimeDays) ||
    !isFinitePositive(mandate.minSampleSizePerArm) ||
    !isFinitePositive(mandate.maxPValue) ||
    mandate.maxPValue > 1 ||
    !isFiniteNonNegative(mandate.minRelativeLiftPct)
  ) {
    issues.push({
      code: "INVALID_INPUT",
      message: "Policy mandate contains invalid, negative, or non-finite thresholds.",
    });
  }
  return issues;
}

/**
 * Deterministically evaluates an AI growth agent's proposed mutation against
 * hard spend caps, unit-economics circuit breakers, experiment mutexes, and
 * statistical power gates before any external API write executes.
 */
export function evaluateMutation(
  mandate: PolicyMandate,
  state: WorkspaceState,
  intent: MutationIntent,
): PolicyReceipt {
  const checksPassed: string[] = [];
  const violations: PolicyViolation[] = [...validateMandate(mandate)];

  if (!intent || typeof intent !== "object" || typeof intent.action !== "string") {
    violations.push({
      code: "INVALID_INPUT",
      message: "Mutation intent must be an object with a valid action.",
    });
    return buildReceipt(mandate, intent, "unknown", checksPassed, violations);
  }

  if (typeof intent.rationale !== "string" || intent.rationale.trim().length < 3) {
    violations.push({
      code: "INVALID_INPUT",
      message: "Mutation intent requires a non-empty rationale.",
    });
  }

  if (violations.length > 0) {
    return buildReceipt(mandate, intent, intent.action, checksPassed, violations);
  }

  checksPassed.push("INPUT_BOUNDS");

  const currentPortfolioSpend = state.campaigns.reduce(
    (sum, c) => sum + c.dailyBudgetUsd,
    0,
  );

  switch (intent.action) {
    case "pause_campaign": {
      const campaign = state.campaigns.find((c) => c.id === intent.campaignId);
      if (!campaign) {
        violations.push({
          code: "UNKNOWN_CAMPAIGN",
          message: `Campaign "${intent.campaignId}" does not exist in workspace state.`,
        });
        return buildReceipt(mandate, intent, intent.action, checksPassed, violations);
      }
      checksPassed.push("DEFENSIVE_PAUSE_EXEMPTION");
      const projected = Math.max(0, currentPortfolioSpend - campaign.dailyBudgetUsd);
      return buildReceipt(mandate, intent, intent.action, checksPassed, violations, projected);
    }

    case "budget_change": {
      const campaign = state.campaigns.find((c) => c.id === intent.campaignId);
      if (!campaign) {
        violations.push({
          code: "UNKNOWN_CAMPAIGN",
          message: `Campaign "${intent.campaignId}" does not exist in workspace state.`,
        });
        return buildReceipt(mandate, intent, intent.action, checksPassed, violations);
      }
      if (!isFinitePositive(intent.newDailyBudgetUsd)) {
        violations.push({
          code: "INVALID_INPUT",
          message: "newDailyBudgetUsd must be a finite positive number.",
        });
        return buildReceipt(mandate, intent, intent.action, checksPassed, violations);
      }

      const deltaUsd = intent.newDailyBudgetUsd - campaign.dailyBudgetUsd;
      const projected = currentPortfolioSpend + deltaUsd;

      if (deltaUsd > 0) {
        if (projected > mandate.maxDailySpendUsd) {
          violations.push({
            code: "MAX_DAILY_SPEND_EXCEEDED",
            message: `Projected spend $${projected.toFixed(2)}/day exceeds mandate cap $${mandate.maxDailySpendUsd.toFixed(2)}/day.`,
          });
        } else {
          checksPassed.push("DAILY_SPEND_ENVELOPE");
        }

        const pctIncrease =
          campaign.dailyBudgetUsd > 0
            ? (deltaUsd / campaign.dailyBudgetUsd) * 100
            : Infinity;
        if (pctIncrease > mandate.maxSingleStepIncreasePct) {
          violations.push({
            code: "MAX_STEP_DELTA_EXCEEDED",
            message: `Budget increase of +${pctIncrease.toFixed(1)}% exceeds single-step cap of +${mandate.maxSingleStepIncreasePct}%.`,
          });
        } else {
          checksPassed.push("SINGLE_STEP_DELTA_CAP");
        }

        const cpa =
          campaign.trailing7dConversions > 0
            ? campaign.trailing7dSpendUsd / campaign.trailing7dConversions
            : Infinity;
        if (cpa > mandate.maxAllowedCpaUsd) {
          violations.push({
            code: "CPA_CIRCUIT_BREAKER_TRIPPED",
            message: `Trailing 7d CPA ($${Number.isFinite(cpa) ? cpa.toFixed(2) : "∞"}) exceeds ceiling ($${mandate.maxAllowedCpaUsd.toFixed(2)}).`,
          });
        } else {
          checksPassed.push("CPA_CIRCUIT_BREAKER");
        }

        const roas =
          campaign.trailing7dSpendUsd > 0
            ? campaign.trailing7dRevenueUsd / campaign.trailing7dSpendUsd
            : 0;
        if (roas < mandate.minAllowedRoas) {
          violations.push({
            code: "ROAS_FLOOR_BREACHED",
            message: `Trailing 7d ROAS (${roas.toFixed(2)}x) is below floor (${mandate.minAllowedRoas.toFixed(2)}x).`,
          });
        } else {
          checksPassed.push("ROAS_FLOOR");
        }
      } else {
        checksPassed.push("BUDGET_REDUCTION_ALLOWED");
      }

      return buildReceipt(mandate, intent, intent.action, checksPassed, violations, projected);
    }

    case "launch_campaign": {
      if (!intent.campaignId.trim() || !intent.channel.trim() || !isFinitePositive(intent.dailyBudgetUsd)) {
        violations.push({
          code: "INVALID_INPUT",
          message: "launch_campaign requires non-empty campaignId, channel, and positive dailyBudgetUsd.",
        });
        return buildReceipt(mandate, intent, intent.action, checksPassed, violations);
      }
      const projected = currentPortfolioSpend + intent.dailyBudgetUsd;
      if (projected > mandate.maxDailySpendUsd) {
        violations.push({
          code: "MAX_DAILY_SPEND_EXCEEDED",
          message: `Launching with $${intent.dailyBudgetUsd.toFixed(2)}/day pushes spend to $${projected.toFixed(2)}/day (cap $${mandate.maxDailySpendUsd.toFixed(2)}/day).`,
        });
      } else {
        checksPassed.push("DAILY_SPEND_ENVELOPE");
      }
      return buildReceipt(mandate, intent, intent.action, checksPassed, violations, projected);
    }

    case "start_experiment": {
      if (!intent.experimentId.trim() || !intent.channel.trim() || !intent.surface.trim()) {
        violations.push({
          code: "INVALID_INPUT",
          message: "start_experiment requires experimentId, channel, and surface.",
        });
        return buildReceipt(mandate, intent, intent.action, checksPassed, violations);
      }
      const conflict = state.activeExperiments.find(
        (exp) =>
          exp.channel.toLowerCase() === intent.channel.toLowerCase() ||
          exp.surface.toLowerCase() === intent.surface.toLowerCase(),
      );
      if (conflict) {
        violations.push({
          code: "EXPERIMENT_MUTEX_CONFLICT",
          message: `Active experiment "${conflict.id}" already locks channel "${conflict.channel}" / surface "${conflict.surface}".`,
        });
      } else {
        checksPassed.push("EXPERIMENT_MUTEX");
      }
      return buildReceipt(mandate, intent, intent.action, checksPassed, violations);
    }

    case "declare_experiment_winner": {
      const {
        runtimeDays,
        controlVisitors,
        controlConversions,
        variantVisitors,
        variantConversions,
      } = intent;

      if (
        !isFiniteNonNegative(runtimeDays) ||
        !isFinitePositive(controlVisitors) ||
        !isFinitePositive(variantVisitors) ||
        !isFiniteNonNegative(controlConversions) ||
        !isFiniteNonNegative(variantConversions) ||
        controlConversions > controlVisitors ||
        variantConversions > variantVisitors
      ) {
        violations.push({
          code: "INVALID_INPUT",
          message: "Invalid experiment counts or conversions exceed visitors.",
        });
        return buildReceipt(mandate, intent, intent.action, checksPassed, violations);
      }

      if (runtimeDays < mandate.minExperimentRuntimeDays) {
        violations.push({
          code: "MIN_RUNTIME_DAYS_NOT_MET",
          message: `Runtime of ${runtimeDays} days is below minimum ${mandate.minExperimentRuntimeDays} days.`,
        });
      } else {
        checksPassed.push("MIN_RUNTIME_DAYS");
      }

      if (
        controlVisitors < mandate.minSampleSizePerArm ||
        variantVisitors < mandate.minSampleSizePerArm
      ) {
        violations.push({
          code: "MIN_SAMPLE_SIZE_NOT_MET",
          message: `Sample sizes (${controlVisitors} / ${variantVisitors}) are below minimum ${mandate.minSampleSizePerArm} per arm.`,
        });
      } else {
        checksPassed.push("MIN_SAMPLE_SIZE");
      }

      const stats = twoProportionZTest(
        controlVisitors,
        controlConversions,
        variantVisitors,
        variantConversions,
      );

      if (
        stats.pValue > mandate.maxPValue ||
        stats.relativeLiftPct < mandate.minRelativeLiftPct
      ) {
        violations.push({
          code: "STATISTICAL_SIGNIFICANCE_NOT_MET",
          message: `Lift ${stats.relativeLiftPct.toFixed(1)}% (p=${stats.pValue.toFixed(4)}) fails p <= ${mandate.maxPValue} and lift >= ${mandate.minRelativeLiftPct}%.`,
        });
      } else {
        checksPassed.push("STATISTICAL_SIGNIFICANCE");
      }

      return buildReceipt(
        mandate,
        intent,
        intent.action,
        checksPassed,
        violations,
        undefined,
        stats,
      );
    }

    default: {
      violations.push({
        code: "INVALID_INPUT",
        message: "Unsupported mutation action.",
      });
      return buildReceipt(mandate, intent, "unknown", checksPassed, violations);
    }
  }
}
