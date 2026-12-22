# Telegram Mini App Posting Dashboard

A single-service React/Vite Mini App and Express server. Configuration is persisted locally in `server/config.json`; no external database is used. Posts are sent through Telegram's official Bot API as the bot, not as the signed-in user.

## Requirements

- Node.js 20 or newer
- A Telegram bot token from [@BotFather](https://t.me/BotFather)
- The numeric Telegram user ID authorized to administer the app

## Local setup

1. Copy `.env.example` to `.env` and set `BOT_TOKEN`, `ALLOWED_USER_ID`, and optionally `PORT`.
2. Install and build:

   ```sh
   npm run build
   ```

3. Start the server with the environment variables configured:

   ```sh
   npm start
   ```

4. Open `http://localhost:3000/health` to confirm the service is running. Telegram Mini Apps require HTTPS; use a secure tunnel for local Telegram testing.

## Render deployment

Create a **Web Service** from this repository:

- **Build Command:** `npm run build`
- **Start Command:** `npm start`
- **Environment:** Node
- Add `BOT_TOKEN` and `ALLOWED_USER_ID` as Render environment variables. `PORT` is supplied by Render; the server listens on it.

`server/config.json` is created with defaults on first boot and updated whenever settings are saved or posts are attempted. Render's default filesystem is ephemeral; configuration may be lost when an instance is replaced or redeployed. If durable persistence is required, attach a persistent disk and mount it at the app's `server` directory (or otherwise preserve `server/config.json`). This app does not use a database.

## BotFather Mini App setup

1. Create a bot with `@BotFather` and copy its token into the Render `BOT_TOKEN` environment variable.
2. Deploy the service and copy its HTTPS URL, such as `https://your-service.onrender.com`.
3. In `@BotFather`, open `/mybots`, select your bot, then choose **Bot Settings → Configure Mini App** (the menu may label this **Main App**). Enable the Main Mini App and set its URL to your deployed Render URL. This is the setting that adds the **Launch app** button to the bot's profile; `/setmenubutton` alone only adds a button in the chat menu.
4. If you have not registered the Mini App yet, use `/newapp` in `@BotFather`, select the bot, and set the same HTTPS URL. Then return to the bot's Main App settings and enable it so it appears on the profile.
5. Open the bot's profile in Telegram and tap **Launch app**. The dashboard lets you configure the message, schedule, and target groups.
6. Add the bot to each destination group from the Telegram account configured as `ALLOWED_USER_ID` and grant it permission to send messages. While the service is running, the dashboard automatically lists any group the bot joins where the `ALLOWED_USER_ID` account is a member. It doesn't matter who added the bot, so a group admin can add it to a group you belong to. The server checks your membership with `getChatMember`. If the bot is an admin in a group, it also lists the group when your account joins later. Newly detected groups start inactive; enable them in the dashboard when you want them included. Groups the bot was already in before discovery started can still be entered manually by chat ID or public `@username`. The bot can never post in a group it has not been added to, even if you are a member there.
7. Set `ALLOWED_USER_ID` to your own numeric Telegram account ID. The API validates Telegram's signed Mini App init data and rejects other users.

The message composer sends HTML-formatted content. For example, use `<b>bold</b>` and `<a href="https://example.com">a link</a>`. Inline-button destinations must be HTTPS URLs.

## Runtime and safety notes

- `/health` is public for uptime monitoring. All `/api/*` routes require fresh Telegram Web App init data for the configured `ALLOWED_USER_ID`.
- Scheduled posting checks every 30 seconds, only runs when enabled and within the configured timezone/hour window, and sends to active groups sequentially. The minimum interval is five minutes.
- Telegram does not let bots enumerate the groups belonging to their owner. Automatic discovery only sees groups where the bot itself is added, via Telegram `getUpdates`; the bot needs permission to post. Discovery requires that no webhook or other `getUpdates` consumer is already configured for this bot. Its current connection status and any conflict are shown in the dashboard.
- The random delay setting adds bounded timing variability to the schedule. Use this only for reasonable cadence; it is not a way to bypass Telegram rules or group expectations.
- Keep the Render free tier awake with an external uptime pinger that requests `https://YOUR-SERVICE.onrender.com/health`. Free services can still have limited availability and ephemeral storage.
