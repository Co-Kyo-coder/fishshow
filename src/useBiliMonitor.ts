import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { desktop } from "./api";
import { processAutoRead, settingsEvent } from "./biliAutoRead";

const interval = 10 * 60 * 1000;

type Account = { loggedIn: boolean; userId: string | null };
type Feed = {
  enabledMentions: boolean;
  enabledFavorites: boolean;
  notices: string[];
  items: Parameters<typeof processAutoRead>[1];
};

export function useBiliMonitor() {
  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let running: AbortController | undefined;
    let requested = false;
    let timer: number;
    // Only the window that changed settings starts a new sync. Other windows
    // retire their old queues, including changes to the native source switches.
    const channel = new BroadcastChannel(settingsEvent);
    channel.onmessage = () => {
      running?.abort();
      window.dispatchEvent(new Event("fishshow-bili-inbox"));
    };
    function changed() {
      running?.abort();
      channel.postMessage("changed");
      wake();
    }
    function schedule(delay: number) {
      window.clearTimeout(timer);
      if (!disposed) timer = window.setTimeout(run, delay);
    }
    function wake() {
      if (running) requested = true;
      else schedule(100);
    }
    async function run() {
      running = new AbortController();
      const { signal } = running;
      requested = false;
      try {
        const account = await invoke<Account>("bili_account_status");
        if (signal.aborted || !account.loggedIn || !account.userId) return;
        const feed = await invoke<Feed>("bili_feed_sync", {
          manual: false,
          expectedUserId: account.userId,
        });
        if (signal.aborted) return;
        window.dispatchEvent(new Event("fishshow-bili-inbox"));
        if (
          feed.notices?.length ||
          (!feed.enabledMentions && !feed.enabledFavorites)
        )
          return;
        const current = await invoke<Account>("bili_account_status");
        if (
          !signal.aborted &&
          current.userId === account.userId &&
          current.loggedIn
        ) {
          await processAutoRead(
            account.userId,
            feed.items,
            {
              mentions: feed.enabledMentions,
              favorites: feed.enabledFavorites,
            },
            signal,
          );
        }
      } catch (error) {
        if (!signal.aborted)
          window.dispatchEvent(
            new CustomEvent("fishshow-bili-monitor-error", {
              detail: String(error),
            }),
          );
      } finally {
        running = undefined;
        schedule(requested ? 100 : interval);
      }
    }
    schedule(700);
    window.addEventListener("fishshow-bili-account", changed);
    window.addEventListener(settingsEvent, changed);
    window.addEventListener("online", wake);
    return () => {
      disposed = true;
      running?.abort();
      channel.close();
      window.clearTimeout(timer);
      window.removeEventListener("fishshow-bili-account", changed);
      window.removeEventListener(settingsEvent, changed);
      window.removeEventListener("online", wake);
    };
  }, []);
}
