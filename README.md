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
2. Set the bot's menu button using `/setmenubutton`, select your bot, enter a label, and provide the deployed Render HTTPS URL.
3. Alternatively, use `/newapp` in `@BotFather` to register a Mini App and set its HTTPS URL.
4. Add the bot to each destination group and grant it permission to send messages. Add those groups in the dashboard using their chat IDs or public `@username`.
5. Set `ALLOWED_USER_ID` to your own numeric Telegram account ID. The API validates Telegram's signed Mini App init data and rejects other users.

The message composer sends HTML-formatted content. For example, use `<b>bold</b>` and `<a href="https://example.com">a link</a>`. Inline-button destinations must be HTTPS URLs.

## Runtime and safety notes

- `/health` is public for uptime monitoring. All `/api/*` routes require fresh Telegram Web App init data for the configured `ALLOWED_USER_ID`.
- Scheduled posting checks every 30 seconds, only runs when enabled and within the configured timezone/hour window, and sends to active groups sequentially. The minimum interval is five minutes.
- The random delay setting adds bounded timing variability to the schedule. Use this only for reasonable cadence; it is not a way to bypass Telegram rules or group expectations.
- Keep the Render free tier awake with an external uptime pinger that requests `https://YOUR-SERVICE.onrender.com/health`. Free services can still have limited availability and ephemeral storage.
