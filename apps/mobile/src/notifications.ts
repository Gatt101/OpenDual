// Notifications without a push service: Android wakes the app now and then, it asks the paired computers what is new, and
// the phone itself shows it. Nothing about the owner's work goes through anyone else's server.
import * as BackgroundTask from "expo-background-task";
import { File, Paths } from "expo-file-system";
import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import { useCallback, useEffect, useState } from "react";
import { AppState, Linking } from "react-native";
import { loadComputers } from "./computers";
import { lookForNews, placeSchema, type NewsMemory, type Place } from "./news";
import { clientFor, store } from "./session";

const TASK = "opendual.news";
const CHANNEL = "news";
/** The buttons under an alert, and the one that needs no app on screen. */
const ALERT = "alert";
const MUTE = "mute";
const ANSWERS = "opendual.answers";
/** Set once the owner was asked, so a no is not asked about at every start. Settings can ask again. */
const ASKED_KEY = "opendual.askedNotifications";
/**
 * Minutes between looks. Android waits longer while the phone sleeps or saves battery.
 * ponytail: a finished task is told minutes later, not at once; that needs a push service (Firebase) and an account with it.
 */
const EVERY_MINUTES = 3;

const memory: NewsMemory = {
  read: async () => { const file = new File(Paths.document, "news.json"); return file.exists ? file.text() : null; },
  write: async (text) => { await new File(Paths.document, "news.json").write(text); },
};

let looking: Promise<unknown> = Promise.resolve();
/** One look at a time, since each starts from what the last one saw. `tell` is off while the owner is in the app. */
function look(tell: boolean): Promise<void> {
  const asked = Date.now();
  const mine = looking.then(async () => {
    // One that was held up until the owner had long left would mark as seen what they never saw.
    if (!tell && AppState.currentState !== "active" && Date.now() - asked > 5_000) return;
    const { all } = await loadComputers(store);
    const news = await lookForNews(all, ({ pairing }) => clientFor(pairing), memory);
    if (!tell || AppState.currentState === "active") return;
    for (const { title, body, place } of news) {
      // The same name replaces the last notification of that chat.
      await Notifications.scheduleNotificationAsync({ identifier: place.conversationId, content: { title, body, data: { ...place }, ...(place.alertId && { categoryIdentifier: ALERT }) }, trigger: { channelId: CHANNEL } })
        .catch(() => undefined); // the others still show, and the Inbox has them all
    }
  });
  looking = mine.catch(() => undefined);
  return mine;
}

/** "Not important" on a notification: that computer's bots stop telling about the sender. */
async function mute(response: Notifications.NotificationResponse): Promise<void> {
  if (response.actionIdentifier !== MUTE) return;
  const { identifier, content } = response.notification.request;
  const place = placeSchema.safeParse(content.data).data;
  const computer = place?.alertId && (await loadComputers(store)).all.find(({ pairing }) => pairing.deviceId === place.deviceId);
  if (!computer) return;
  await clientFor(computer.pairing).call({ op: "answerAlert", alertId: place.alertId!, action: "mute" });
  await Notifications.dismissNotificationAsync(identifier); // only once it worked, so it can be pressed again
}

/** Has to run as the app's code loads: Android starts it for a look without showing anything. */
export function defineNewsTask(): void {
  TaskManager.defineTask<Notifications.NotificationTaskPayload>(ANSWERS, async ({ data }) => {
    if ("actionIdentifier" in data) await mute(data).catch(() => undefined);
    return Notifications.BackgroundNotificationTaskResult.NoData;
  });
  TaskManager.defineTask(TASK, async () => {
    try {
      await look(true);
      return BackgroundTask.BackgroundTaskResult.Success;
    } catch {
      return BackgroundTask.BackgroundTaskResult.Failed;
    }
  });
}

export type NotificationState = "on" | "off" | "blocked";

async function stateNow(): Promise<NotificationState> {
  // Android calls it "denied" before anyone was asked, too; only canAskAgain tells the two apart.
  const { status, granted, canAskAgain } = await Notifications.getPermissionsAsync();
  return status === "granted" ? "on" : canAskAgain && !granted ? "off" : "blocked";
}

/** Asks for notifications once, keeps looking for news, and remembers what the owner saw here as not new. */
export function useNews(): void {
  useEffect(() => {
    void (async () => {
      // Android only asks the owner once there is a channel to ask about.
      await Notifications.setNotificationChannelAsync(CHANNEL, {
        name: "Bots", description: "A bot needs you, or finished its work",
        importance: Notifications.AndroidImportance.HIGH, lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
      });
      await Notifications.setNotificationCategoryAsync(ALERT, [
        { identifier: "open", buttonTitle: "Open" }, { identifier: MUTE, buttonTitle: "Not important", options: { opensAppToForeground: false } },
      ]);
      await Notifications.registerTaskAsync(ANSWERS);
      await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: EVERY_MINUTES });
      if (await stateNow() !== "off" || await store.getItemAsync(ASKED_KEY)) return;
      await store.setItemAsync(ASKED_KEY, "yes");
      await Notifications.requestPermissionsAsync();
    })().catch(() => undefined); // Settings shows whether it is on
    void look(false).catch(() => undefined);
    if (AppState.currentState === "active") void Notifications.dismissAllNotificationsAsync().catch(() => undefined);
    const state = AppState.addEventListener("change", (now) => {
      if (now === "active") void Notifications.dismissAllNotificationsAsync().catch(() => undefined);
      if (now !== "inactive") void look(false).catch(() => undefined);
    });
    return () => state.remove();
  }, []);
}

/** Calls `open` with the chat of a notification the owner tapped, also when that is what started the app. */
export function useTappedNews(open: (place: Place) => void): void {
  useEffect(() => {
    const opened = (response: Notifications.NotificationResponse | null) => {
      const place = placeSchema.safeParse(response?.notification.request.content.data).data;
      if (!response || !place) return;
      Notifications.clearLastNotificationResponse(); // or it would open again the next time the app starts
      if (response.actionIdentifier === MUTE) void mute(response).catch(() => undefined);
      else open(place);
    };
    opened(Notifications.getLastNotificationResponse());
    const subscription = Notifications.addNotificationResponseReceivedListener(opened);
    return () => subscription.remove();
  }, [open]);
}

/** Whether notifications are allowed, for Settings, and what its switch does. Android itself turns them off. */
export function useNotificationState() {
  const [state, setState] = useState<NotificationState>();
  const read = useCallback(() => { void stateNow().then(setState).catch(() => undefined); }, []);
  useEffect(() => {
    read();
    const back = AppState.addEventListener("change", (now) => { if (now === "active") read(); });
    return () => back.remove();
  }, [read]);
  const change = useCallback(async () => {
    if (state === "off") await Notifications.requestPermissionsAsync();
    else await Linking.openSettings();
    read();
  }, [state, read]);
  return { state, change };
}
