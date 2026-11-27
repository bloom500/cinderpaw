/**
 * A teammate's approval request reaches the phone, and YES or NO there answers it (27 Nov: it waited
 * 5 minutes on the desktop only and was refused while the person was away).
 */
import { expect, test } from "bun:test";
import { PhoneApprovals } from "../src/cowork/phone-approvals.ts";
import type { OutboundEvent } from "../src/types.ts";

const ask = (requestId: string, eventType: "approval_requested" | "approval_approved" = "approval_requested"): OutboundEvent => ({
  type: "cowork_event", eventType, agentId: "rook", title: "",
  data: { requestId, agentName: "Rook", description: "Make a change: wp update post" },
});

test("the request is sent to the phone and a YES there approves it", async () => {
  const sent: string[] = [];
  const resolved: Array<[string, boolean]> = [];
  const phone = new PhoneApprovals({ send: (t) => { sent.push(t); return Promise.resolve("sent"); },
    resolve: (id, ok) => { resolved.push([id, ok]); return true; } });
  phone.onEvent(ask("a1"));
  await Promise.resolve();
  expect(sent[0]).toContain("Rook: Make a change: wp update post");
  expect(sent[0]).toContain("YES");
  expect(phone.answer("Da")).toContain("Allowed");
  expect(resolved).toEqual([["a1", true]]);
  expect(phone.answer("da")).toBeNull(); // nothing left to answer
});

test("NO refuses; a request answered on the desktop is no longer waiting", async () => {
  const resolved: Array<[string, boolean, string?]> = [];
  const phone = new PhoneApprovals({ send: () => Promise.resolve("sent"), resolve: (id, ok, note) => { resolved.push([id, ok, note]); return true; } });
  phone.onEvent(ask("a1"));
  await Promise.resolve();
  phone.onEvent(ask("a2"));
  await Promise.resolve();
  phone.onEvent(ask("a1", "approval_approved")); // answered on the desktop meanwhile
  expect(phone.answer("NO.")).toContain("Refused");
  expect(resolved).toEqual([["a2", false, undefined]]);
});

test("anything else the person writes goes to the teammate as what to do instead", async () => {
  // 27 Nov, Darius: "Aici ar trebui sa pot scrie orice, poate vreau ceva diferit ... fara sa mai dau un request".
  const resolved: Array<[string, boolean, string?]> = [];
  const phone = new PhoneApprovals({ send: () => Promise.resolve("sent"), resolve: (id, ok, note) => { resolved.push([id, ok, note]); return true; } });
  phone.onEvent(ask("a1"));
  await Promise.resolve();
  const reply = phone.answer("Nu inca, schimba intai titlul in Oferta de iarna");
  expect(reply).toContain("Rook");
  expect(resolved).toEqual([["a1", false, "Nu inca, schimba intai titlul in Oferta de iarna"]]);
  // A yes with a condition is not a plain yes: the teammate gets the words and asks again if it must.
  phone.onEvent(ask("a2"));
  await Promise.resolve();
  phone.answer("da, dar fara poze");
  expect(resolved.at(-1)).toEqual(["a2", false, "da, dar fara poze"]);
  // A yes, said in a few words, is a yes.
  phone.onEvent(ask("a3"));
  await Promise.resolve();
  expect(phone.answer("Da, fa-o")).toContain("Allowed");
  expect(resolved.at(-1)).toEqual(["a3", true, undefined]);
});

test("with no phone connected nothing is sent and nothing waits for an answer", async () => {
  const phone = new PhoneApprovals({ send: () => null, resolve: () => true });
  phone.onEvent(ask("a1"));
  await Promise.resolve();
  expect(phone.answer("yes")).toBeNull();
});

test("a request the phone did not deliver cannot be answered there", async () => {
  const phone = new PhoneApprovals({ send: () => Promise.resolve(null), resolve: () => true });
  phone.onEvent(ask("a1"));
  await Promise.resolve();
  expect(phone.answer("da")).toBeNull();
});
