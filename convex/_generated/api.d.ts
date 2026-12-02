/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as chainJournal from "../chainJournal.js";
import type * as chainTables from "../chainTables.js";
import type * as commissionJournal from "../commissionJournal.js";
import type * as commissionTables from "../commissionTables.js";
import type * as demo from "../demo.js";
import type * as domain from "../domain.js";
import type * as executionVolume from "../executionVolume.js";
import type * as history from "../history.js";
import type * as historyMath from "../historyMath.js";
import type * as historySources from "../historySources.js";
import type * as historyTables from "../historyTables.js";
import type * as indexer from "../indexer.js";
import type * as productJournal from "../productJournal.js";
import type * as productJournalTables from "../productJournalTables.js";
import type * as queue from "../queue.js";
import type * as workspace from "../workspace.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  chainJournal: typeof chainJournal;
  chainTables: typeof chainTables;
  commissionJournal: typeof commissionJournal;
  commissionTables: typeof commissionTables;
  demo: typeof demo;
  domain: typeof domain;
  executionVolume: typeof executionVolume;
  history: typeof history;
  historyMath: typeof historyMath;
  historySources: typeof historySources;
  historyTables: typeof historyTables;
  indexer: typeof indexer;
  productJournal: typeof productJournal;
  productJournalTables: typeof productJournalTables;
  queue: typeof queue;
  workspace: typeof workspace;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
