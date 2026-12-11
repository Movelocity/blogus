import assert from "node:assert/strict";
import test from "node:test";
import { BASE36_SLUG_LENGTH, generateBase36Slug, isBase36Slug } from "./base36-slug.js";

test("generateBase36Slug generates 6-char lowercase alphanumeric strings", () => {
  for (let i = 0; i < 50; i += 1) {
    const slug = generateBase36Slug();
    assert.equal(slug.length, BASE36_SLUG_LENGTH);
    assert.equal(isBase36Slug(slug), true);
  }
});

test("isBase36Slug rejects Chinese, hyphens, uppercase, and wrong lengths", () => {
  assert.equal(isBase36Slug("a1b2c3"), true);
  assert.equal(isBase36Slug("000000"), true);
  assert.equal(isBase36Slug("A1b2c3"), false);
  assert.equal(isBase36Slug("a1b2c"), false);
  assert.equal(isBase36Slug("a1b2c34"), false);
  assert.equal(isBase36Slug("han-zi"), false);
  assert.equal(isBase36Slug("测试"), false);
});
