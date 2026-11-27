import assert from "node:assert/strict";
import test from "node:test";
import { parseUserSelection, type ResetUser } from "./reset-password.js";

const users: ResetUser[] = [
  { id: "1", email: "admin@example.com", name: "Admin", role: "admin" },
  { id: "2", email: "writer@example.com", name: null, role: "user" }
];

test("parseUserSelection resolves by index", () => {
  assert.equal(parseUserSelection("1", users)?.email, "admin@example.com");
  assert.equal(parseUserSelection(" 2 ", users)?.email, "writer@example.com");
  assert.equal(parseUserSelection("3", users), undefined);
  assert.equal(parseUserSelection("0", users), undefined);
});

test("parseUserSelection resolves by email ignoring case", () => {
  assert.equal(parseUserSelection("admiN@example.com", users)?.id, "1");
  assert.equal(parseUserSelection("missing@example.com", users), undefined);
  assert.equal(parseUserSelection("", users), undefined);
});