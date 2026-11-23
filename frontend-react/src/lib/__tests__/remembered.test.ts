import { describe, expect, it } from 'vitest';
import { priceLabel, rememberedFact } from '../remembered';

const act = (output: string, status: 'done' | 'running' = 'done', tool = 'remember') => ({ tool, status, output });

describe('rememberedFact', () => {
  it("reads the fact from the tool's own report", () => {
    expect(rememberedFact(act('Remembered — diet: vegetarian, no fish'))).toBe('vegetarian, no fish');
  });
  it('shows nothing for the private notebook, a forget, a running call or another tool', () => {
    expect(rememberedFact(act('Remembered — note:plan: step 2 blocked'))).toBeNull();
    expect(rememberedFact(act('Forgotten: diet.'))).toBeNull();
    expect(rememberedFact(act('Remembered — diet: vegetarian', 'running'))).toBeNull();
    expect(rememberedFact(act('Remembered — diet: vegetarian', 'done', 'recall'))).toBeNull();
  });
});

describe('priceLabel', () => {
  it('cents under a cent, dollars above, nothing when free', () => {
    expect(priceLabel(0.004)).toBe('0.4¢');
    expect(priceLabel(0.123)).toBe('$0.12');
    expect(priceLabel(0)).toBeNull();
    expect(priceLabel(Number.NaN)).toBeNull();
  });
});
