import * as DeckyUI from "@decky/ui";
import { getSuspendResumeStore } from "./getSuspendResumeStore";
import { logger } from "../lib/logger";

interface UnregisterObj {
  unregister: () => void;
}
type NofityCallback = (...args: unknown[]) => void;

interface SleepManager {
  RegisterForNotifyResumeFromSuspend: (callback: NofityCallback) => UnregisterObj;
  RegisterForNotifyRequestSuspend: (callback: NofityCallback) => UnregisterObj;
};
const NullCallback = () => { };

type VarFilter = (value: unknown, name?: string) => unknown;
// `findVar` only exists in the Decky UI 5.x runtime (provided by the loader), but we are still using 4.x typings.
type DeckyUIRuntime = typeof DeckyUI & { findVar?: (filter: VarFilter, minVars?: number) => unknown };

function isSleepManager(value: unknown): value is SleepManager {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as Partial<Record<keyof SleepManager, unknown>>;
  return typeof candidate.RegisterForNotifyResumeFromSuspend === "function" &&
    typeof candidate.RegisterForNotifyRequestSuspend === "function";
}

/**
 * Older SteamOS builds export the SleepManager from its module, while newer
 * builds (SteamRT3) only keep it in module scope. The latter can only be found
 * via `findVar`, which is available starting with Decky UI 5.x runtime.
 */
function findSleepManager(): SleepManager | null {
  const exported: unknown = DeckyUI.findModuleExport(isSleepManager);
  if (isSleepManager(exported)) {
    return exported;
  }

  const { findVar } = DeckyUI as DeckyUIRuntime;
  if (typeof findVar !== "function") {
    logger.warn("SleepManager is not exported and findVar is unavailable - Decky Loader might be outdated.");
    return null;
  }

  const scoped = findVar(isSleepManager);
  return isSleepManager(scoped) ? scoped : null;
}

/**
 * Invokes appropriate callback when user suspends or unsuspends the deck.
 */
export function registerForSuspendNotifications(onSuspend: () => Promise<void>, onResume: () => Promise<void>): () => void {
  const sleepManager = findSleepManager();
  if (!sleepManager) {
    logger.toast("Failed to find SleepManager!", { output: "error" });
    return NullCallback;
  }

  const suspendResumeStore = getSuspendResumeStore();
  if (!suspendResumeStore) {
    logger.toast("Failed to get SuspendResumeStore!", { output: "error" });
    return NullCallback;
  }

  try {
    let unblockSuspend: typeof NullCallback | null = null;
    let handlingSuspend = false;
    let handlingResume = false;
    let requestedSuspendDuringResume = false;

    const handleSuspend = () => {
      if (handlingResume) {
        requestedSuspendDuringResume = true;
      }

      if (unblockSuspend && !handlingSuspend && !handlingResume) {
        handlingSuspend = true;
        onSuspend()
          .catch((err) => logger.critical(err))
          .finally(() => {
            handlingSuspend = false;
            unblockSuspend?.();
            unblockSuspend = null;
            suspendResumeStore.RequestSleep();
          });
      }
    };
    const handleResume = () => {
      if (!unblockSuspend) {
        handlingResume = true;
        unblockSuspend = suspendResumeStore.BlockSuspendAction();
        onResume()
          .catch((err) => logger.critical(err))
          .finally(() => {
            handlingResume = false;
            if (requestedSuspendDuringResume) {
              requestedSuspendDuringResume = false;
              suspendResumeStore.RequestSleep();
            }
          });
      }
    };

    const unregisterOnSuspend = sleepManager.RegisterForNotifyRequestSuspend((..._args) => handleSuspend());
    const unregisterOnResume = sleepManager.RegisterForNotifyResumeFromSuspend((..._args) => handleResume());

    unblockSuspend = suspendResumeStore.BlockSuspendAction();
    return () => {
      unregisterOnSuspend.unregister();
      unregisterOnResume.unregister();
      unblockSuspend?.();
      unblockSuspend = null;
    };
  } catch (error) {
    logger.critical(error);
    return NullCallback;
  }
}
