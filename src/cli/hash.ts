import { hash } from "node:crypto";
import type { Hash } from "../core/digest.ts";

/**
 * SHA-256 through `node:crypto`. In Node the chained digest runs about 2.5 times faster with it than with
 * `crypto.subtle` (ADR 0003), and the value is the same.
 */
export const native: Hash = async (data) => hash("sha256", data, "buffer");
