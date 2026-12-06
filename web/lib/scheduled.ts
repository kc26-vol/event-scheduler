import { createArchive } from "./backup";
import { putSetting, type Bindings } from "./db";
import { dispatchShiftReminders } from "./shift-reminders";
import { dispatchNoticeCampaigns } from "./notice-dispatch";

async function backup(env: Bindings, date: Date) {
  try {
    const entry = await createArchive(env, "auto", date);
    if (entry) await putSetting(env.DB, "autobackup_error", "").run();
  } catch (error) {
    await putSetting(
      env.DB,
      "autobackup_error",
      "バックアップに失敗しました (" + date.toISOString() + ")",
    ).run();
    throw error;
  }
}

export async function scheduledTasks(env: Bindings, date: Date) {
  const jobs = await Promise.allSettled([
    backup(env, date),
    dispatchNoticeCampaigns(env),
    dispatchShiftReminders(env),
  ]);
  if (jobs.some((job) => job.status === "rejected"))
    throw Error("定期処理に失敗しました");
}
