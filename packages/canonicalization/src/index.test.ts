import { describe, expect, it } from "vitest";
import type { Hex, VerificationCheck } from "@noema/economic-kernel";
import {
  canonicalJson,
  computeRoots,
  EVIDENCE_LEAF_DOMAIN,
  evidenceLeaves,
  evidenceMerkleRoot,
  HASHING_VERSION,
  hashCanonical,
  hashEvidenceLeaf,
  hashUtf8,
  MERKLE_DOMAIN
} from "./index.js";
import { makeEconomicObject } from "../../../tests/helpers.js";

/**
 * Independent reimplementation of the documented Merkle rule, written from
 * HASHING_SPEC.md rather than from the implementation: leaves sorted, each
 * pair sorted before hashing, and each layer above the first sorted before
 * it is paired. `sortAboveFirstLayer: false` omits only that last sort, so a
 * differing root proves the sort is load-bearing.
 */
function referenceMerkleRoot(leaves: Hex[], sortAboveFirstLayer: boolean): Hex {
  let layer = [...leaves].sort();
  while (layer.length > 1) {
    const next: Hex[] = [];
    for (let index = 0; index < layer.length; index += 2) {
      const pair = [layer[index]!, layer[index + 1] ?? layer[index]!].sort();
      next.push(
        hashCanonical({
          domain: MERKLE_DOMAIN,
          hashingVersion: HASHING_VERSION,
          left: pair[0],
          right: pair[1]
        })
      );
    }
    layer = sortAboveFirstLayer ? next.sort() : next;
  }
  const root = layer[0];
  if (root === undefined) {
    throw new Error("reference Merkle root unexpectedly missing");
  }
  return root;
}

describe("canonicalization", () => {
  it("uses deterministic RFC 8785 JSON ordering", () => {
    expect(canonicalJson({ b: 2, a: 1 })).toBe('{"a":1,"b":2}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe('{"a":1,"b":2}');
  });

  it("does not let operational timestamps change the object root", () => {
    const first = makeEconomicObject();
    const second = makeEconomicObject({
      createdAt: 1_800_000_000_000,
      updatedAt: 1_800_000_000_999
    });
    expect(computeRoots(first).objectRoot).toBe(computeRoots(second).objectRoot);
  });

  it("makes evidence roots independent of input order", () => {
    const first = makeEconomicObject();
    const primaryEvidence = first.evidence[0];
    if (primaryEvidence === undefined) {
      throw new Error("fixture evidence missing");
    }
    const secondEvidence = {
      ...primaryEvidence,
      id: "evidence:fixture:secondary",
      contentHash: hashUtf8("secondary")
    };
    expect(
      evidenceMerkleRoot([primaryEvidence, secondEvidence])
    ).toBe(evidenceMerkleRoot([secondEvidence, primaryEvidence]));
  });

  // O9 test vectors, pinned 2026-12-08. Each vector pins the value the
  // implementation computed on that date and asserts the rule from the spec
  // text, so a change to the rule fails the test instead of silently moving
  // a root.

  it("hashes an empty evidence set as the Merkle domain payload", () => {
    expect(evidenceMerkleRoot([])).toBe(
      hashCanonical({ domain: MERKLE_DOMAIN, hashingVersion: HASHING_VERSION, leaves: [] })
    );
    expect(evidenceMerkleRoot([])).toBe(
      "0x49d4d383bec900caa25dd980e864dd9209bd84ff20fb4b0835f07be5680ad922"
    );
    expect(evidenceMerkleRoot([])).not.toBe(
      "0x0000000000000000000000000000000000000000000000000000000000000000"
    );
    expect(evidenceLeaves([])).toEqual([]);
  });

  it("defaults an absent freshness to UNKNOWN in the evidence leaf", () => {
    const primary = makeEconomicObject().evidence[0];
    if (primary === undefined) {
      throw new Error("fixture evidence missing");
    }
    const withoutFreshness = { ...primary };
    delete withoutFreshness.freshness;
    const withUnknown = { ...primary, freshness: "UNKNOWN" as const };
    expect(hashEvidenceLeaf(withoutFreshness)).toBe(hashEvidenceLeaf(withUnknown));
    expect(hashEvidenceLeaf(withoutFreshness)).toBe(
      "0x66c6263f4eb47fdeff3c659e50d146dd95e4a6c91c0e97037c9023820d6743d3"
    );
    // The default is visible in the payload itself, not just in the hash.
    expect(hashEvidenceLeaf(withoutFreshness)).toBe(
      hashCanonical({
        domain: EVIDENCE_LEAF_DOMAIN,
        hashingVersion: HASHING_VERSION,
        id: primary.id,
        type: primary.type,
        source: primary.source,
        contentHash: primary.contentHash,
        locator: primary.locator ?? null,
        observedAt: primary.observedAt,
        fetchedAt: primary.fetchedAt,
        authority: primary.authority,
        freshness: "UNKNOWN",
        metadata: primary.metadata
      })
    );
    // A stated freshness is a different leaf.
    expect(hashEvidenceLeaf(primary)).toBe(
      "0x2ea1bc7d80a2484c4b645806da72b0bf2b6c4ccf503258c35b70841e31d56e8e"
    );
    expect(hashEvidenceLeaf(primary)).not.toBe(hashEvidenceLeaf(withoutFreshness));
  });

  it("sorts each Merkle layer above the first before pairing", () => {
    const primary = makeEconomicObject().evidence[0];
    if (primary === undefined) {
      throw new Error("fixture evidence missing");
    }
    const five = ["one", "two", "three", "four", "five"].map((word) => ({
      ...primary,
      id: `evidence:fixture:${word}`,
      contentHash: hashUtf8(word)
    }));
    const leaves = evidenceLeaves(five);
    expect(evidenceMerkleRoot(five)).toBe(
      "0xab49f62e3e2c732d8fb9dcef702c185dad93e5702b9c962de2b12a9e2e7a1163"
    );
    expect(evidenceMerkleRoot(five)).toBe(referenceMerkleRoot(leaves, true));
    // The same reference without the above-first-layer sort gives a different
    // root for this set, so the sort is load-bearing, not incidental.
    expect(referenceMerkleRoot(leaves, false)).toBe(
      "0x4472b31d1a2fcef6e3e2a145d5d3a3bc2be439bb422edf2582bb2dd10d08d936"
    );
    expect(evidenceMerkleRoot(five)).not.toBe(referenceMerkleRoot(leaves, false));
  });

  it("hashes only the whitelisted verification check fields", () => {
    const check: VerificationCheck = {
      id: "check:fixture",
      type: "PIN",
      subject: "object:fixture",
      result: "PASS",
      evidence: ["evidence:fixture:primary"],
      ruleVersion: "v1",
      timestamp: 1_700_000_000_000
    };
    const withChecks = (checks: VerificationCheck[]) =>
      makeEconomicObject({
        verification: { status: "UNRESOLVED", verifierVersion: "pending", checks }
      });
    expect(computeRoots(withChecks([check])).objectRoot).toBe(
      "0xa197c91611a7310d0b230a9f813e385b71debd8a08510268902b7ddbbf629d9c"
    );
    // timestamp is a real check field the projection drops.
    const otherTimestamp = { ...check, timestamp: 1_700_000_000_999 };
    expect(computeRoots(withChecks([otherTimestamp])).objectRoot).toBe(
      computeRoots(withChecks([check])).objectRoot
    );
    // A field outside the whitelist does not change the root either.
    const extraField = { ...check, note: "extra field the spec does not hash" };
    expect(computeRoots(withChecks([extraField])).objectRoot).toBe(
      computeRoots(withChecks([check])).objectRoot
    );
    // reason is included when defined.
    const withReason = { ...check, reason: "because" };
    expect(computeRoots(withChecks([withReason])).objectRoot).toBe(
      "0xe1530ef68013027932a6f8e87ce649c1e0f33c2832042ebe2ebad8309ec2e171"
    );
    expect(computeRoots(withChecks([withReason])).objectRoot).not.toBe(
      computeRoots(withChecks([check])).objectRoot
    );
  });
});
