import { describe, it, expect } from "bun:test";
import { turnPolicy } from "../src/core/turn-policy.ts";

const later = (s: string) => turnPolicy(s).deferredOnly;

describe("turnPolicy: when a message is a request for later", () => {
  it("knows 'in N days' in Romanian as well as in English", () => {
    expect(later("I have to pay a tax in 14 days")).toBe(true);
    expect(later("În 14 zile trebuie să plătesc o taxă")).toBe(true);
    expect(later("in 14 zile trebuie sa platesc taxa")).toBe(true);
    expect(later("Peste 14 zile trebuie să plătesc o taxă")).toBe(true);
    expect(later("Amintește-mi peste 2 ore să sun la bancă")).toBe(true);
  });

  it("a question about later is answered now, in Romanian as in English", () => {
    expect(later("What do I have to pay in 14 days?")).toBe(false);
    expect(later("Ce taxe trebuie să plătesc peste 14 zile?")).toBe(false);
    expect(later("Când trebuie să plătesc taxa în 14 zile?")).toBe(false);
  });

  it("ordinary work stays work", () => {
    expect(later("Scrie-mi un email către contabil")).toBe(false);
    expect(later("Nu-mi aminti peste 14 zile")).toBe(false);
  });
});
