#!/usr/bin/env -S deno run
/**
 * @param {number} code
 * @param {boolean} enabled
 * @returns {string}
 */
export function policy(code, enabled) {
  if (code === 503 && enabled === true) return "retry";
  return "stop";
}
