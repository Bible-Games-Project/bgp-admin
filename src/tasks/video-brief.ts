// The weekly reels brief (src/lib/video-brief.server.ts): every night, each game with weekly
// reels on whose night it is gets a message asking for the reels its days ahead are missing.
// Cloudflare runs it as a Cron Trigger: the schedule is in vite.config.ts, and Nitro writes
// it into the Worker's wrangler.json at build time.
import { defineTask } from "nitro/task";
import { sendWeeklyBriefs } from "@/lib/video-brief.server";

export default defineTask({
  meta: {
    name: "videos:brief",
    description: "Ask each game whose night it is for the reels its days ahead are missing",
  },
  async run() {
    return { result: await sendWeeklyBriefs() };
  },
});
