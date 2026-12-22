export interface PlanDefinition {
  id: 'free' | 'pro' | 'team';
  name: string;
  monthlyPriceCents: number;
  maxSeats: number;
  maxWorkspaces: number;
  maxStorageBytes: number;
  maxMonthlyTokens: number;
  maxFileSizeBytes: number;
}

export const DEFAULT_PLANS: Record<PlanDefinition['id'], PlanDefinition> = {
  free: {
    id: 'free',
    name: 'Free',
    monthlyPriceCents: 0,
    maxSeats: 3,
    maxWorkspaces: 2,
    maxStorageBytes: 100 * 1024 * 1024,
    maxMonthlyTokens: 100_000,
    maxFileSizeBytes: 10 * 1024 * 1024,
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    monthlyPriceCents: 2900,
    maxSeats: 10,
    maxWorkspaces: 10,
    maxStorageBytes: 5 * 1024 * 1024 * 1024,
    maxMonthlyTokens: 2_000_000,
    maxFileSizeBytes: 50 * 1024 * 1024,
  },
  team: {
    id: 'team',
    name: 'Team',
    monthlyPriceCents: 9900,
    maxSeats: 50,
    maxWorkspaces: 50,
    maxStorageBytes: 50 * 1024 * 1024 * 1024,
    maxMonthlyTokens: 10_000_000,
    maxFileSizeBytes: 100 * 1024 * 1024,
  },
};

export interface ModelPricing {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

export const MODEL_PRICING_USD: Record<string, ModelPricing> = {
  'gpt-4o-mini': { inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 },
  'gpt-4o': { inputPerMillionUsd: 2.5, outputPerMillionUsd: 10.0 },
  'text-embedding-3-small': { inputPerMillionUsd: 0.02, outputPerMillionUsd: 0 },
  'text-embedding-3-large': { inputPerMillionUsd: 0.13, outputPerMillionUsd: 0 },
  'mock-chat': { inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
  'mock-embed': { inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
};

export function estimateCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing = MODEL_PRICING_USD[model] ?? {
    inputPerMillionUsd: 0,
    outputPerMillionUsd: 0,
  };
  const cost =
    (inputTokens / 1_000_000) * pricing.inputPerMillionUsd +
    (outputTokens / 1_000_000) * pricing.outputPerMillionUsd;
  return Number(cost.toFixed(6));
}
