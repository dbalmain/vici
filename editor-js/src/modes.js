// vici's modes as this package names them.

import { INSERT, NORMAL, REPLACE, VISUAL, VISUAL_LINE } from "@dbalmain/vici";

/**
 * vici's mode constants as the public names `VimEditor#mode` reports.
 * @type {Map<number, string>}
 */
export const MODE_KEY = new Map([
  [NORMAL, "normal"],
  [INSERT, "insert"],
  [REPLACE, "replace"],
  [VISUAL, "visual"],
  [VISUAL_LINE, "visual-line"],
]);

/** @param {number} mode @returns {string} */
export const modeKey = (mode) => MODE_KEY.get(mode) ?? "";

/**
 * What the status line says of each.
 * @type {Map<number, string>}
 */
export const MODE_NAME = new Map([
  [NORMAL, ""],
  [INSERT, "-- INSERT --"],
  [REPLACE, "-- REPLACE --"],
  [VISUAL, "-- VISUAL --"],
  [VISUAL_LINE, "-- VISUAL LINE --"],
]);
