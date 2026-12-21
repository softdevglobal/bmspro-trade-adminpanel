/**
 * pm2 setup for a single EC2 instance: the web app plus the scheduler that Vercel's cron would
 * otherwise provide (email-sync, agent-run, email-outbox, digests, reminders...).
 *
 *   npm ci && npm run build
 *   pm2 start ecosystem.config.cjs
 *   pm2 save && pm2 startup        (then run the command it prints)
 *
 * Both processes read secrets from .env.local in this folder (CRON_SECRET, AI_AGENT_ENABLED=true...).
 * Run the scheduler on ONE instance only. Change PORT here if you serve on another port.
 */
const PORT = 3000;

module.exports = {
  apps: [
    {
      name: "bms-web",
      script: "node_modules/next/dist/bin/next",
      args: `start --port ${PORT}`,
      node_args: "--env-file=.env.local",
      env: { NODE_ENV: "production", PORT },
      max_memory_restart: "1G",
    },
    {
      name: "bms-crons",
      script: "scripts/cron-runner.mjs",
      interpreter: "node",
      node_args: "--env-file=.env.local",
      // Sophie's two jobs every minute; everything else on its vercel.json schedule.
      // Add ",--skip=overdue-invoices,sophie-callbacks" to args to leave jobs out.
      args: [`--url=http://localhost:${PORT}`, "--fast=email-sync,agent-run"],
      autorestart: true,
      restart_delay: 5000,
    },
  ],
};
