# Talking to My Google Home from a Terminal

I wanted a dead-simple way to send text messages to the Google Home speaker in my kitchen — no app, no voice command, just a `curl` request. Turns out you don't need Google's cloud APIs or an Actions console project to do this. Google Home speakers speak the Chromecast protocol locally, and that protocol is wide open on your home network. So I built a tiny Node server that does exactly one thing: takes some text, turns it into speech, and casts it straight to the speaker's IP address.

This README walks through what the project does, how to run it, and — since this trips people up the most — how to actually find your Google Home's IP address.

## What this actually does

Under the hood, there are only two moving parts:

1. **[`google-tts-api`](https://www.npmjs.com/package/google-tts-api)** turns your text into a URL that points to an MP3 of Google's TTS voice saying it. No API key needed, no audio file to generate or store yourself.
2. **[`castv2-client`](https://www.npmjs.com/package/castv2-client)** talks the Chromecast protocol directly to your speaker over your local network and tells it "hey, go play this MP3 URL."

Wrap that in a small Express server with one route, and you've got a self-hosted announcement API. No cloud dependency beyond Google's public translate-TTS endpoint (which is what powers the audio).

## Project structure

```
gh-broadcast/
├── .env            # your Google Home IP + server port
├── package.json
└── server.js       # the whole app lives here
```

That's it. One file does the routing, validation, TTS lookup, and casting.

## Getting it running

**1. Install dependencies**

```bash
npm install
```

**2. Configure your `.env`**

```env
GOOGLE_HOME_IP=192.168.1.50
PORT=3000
```

Replace `192.168.1.50` with your actual speaker's IP — see the section below if you don't know it offhand.

**3. Start the server**

```bash
npm start
```

You should see:

```
gh-broadcast server listening on port 3000
Target Google Home: 192.168.1.50
```

**4. Send it a message**

```bash
curl -X POST http://localhost:3000/api/broadcast \
  -H "Content-Type: application/json" \
  -d '{"message": "Dinner is ready!"}'
```

If everything's wired up correctly, your speaker should chime in with the announcement a second or two later, and you'll get back:

```json
{ "success": true, "message": "Broadcast started." }
```

> **On Windows?** PowerShell aliases `curl` to `Invoke-WebRequest`, which doesn't accept `-H`/`-d` the way real curl does — you'll get errors like `Cannot bind parameter 'Headers'`. Use `Invoke-RestMethod` instead, which is built for JSON APIs like this one:
>
> ```powershell
> Invoke-RestMethod -Uri http://localhost:3000/api/broadcast -Method Post -ContentType "application/json" -Body '{"message": "Dinner is ready!"}'
> ```
>
> If you use `Invoke-WebRequest` instead, older PowerShell versions may show a **"Security Warning: Script Execution Risk"** prompt asking to confirm before parsing the response. This is harmless (our API just returns JSON, nothing to execute) — add `-UseBasicParsing` to skip it:
>
> ```powershell
> Invoke-WebRequest -Uri http://localhost:3000/api/broadcast -Method Post -ContentType "application/json" -Body '{"message": "Dinner is ready!"}' -UseBasicParsing
> ```
>
> Prefer real curl syntax? Call the actual binary directly with `curl.exe` (note the escaped quotes):
>
> ```powershell
> curl.exe -X POST http://localhost:3000/api/broadcast -H "Content-Type: application/json" -d '{\"message\": \"Dinner is ready!\"}'
> ```

## Finding your Google Home's IP address

This is the part most people get stuck on, so here are three ways to find it — pick whichever is easiest for you.

### Option 1: The Google Home app (easiest)
Personal experience: Restart Google Home, Restart your Wifi router by power OFF and ON.
Disconnect and then connect your phone from your Wifi router at same time.

1. Open the **Google Home** app on your phone.
2. Tap the speaker/display you want to control.
3. Tap the **gear icon** (Settings) in the top corner.
4. Scroll down to **Device information**.
5. Look for **IP address** — it'll be listed right there, something like `192.168.1.50`.

### Option 2: Your router's admin page

Every router keeps a list of connected devices, usually under a name like "Connected Devices," "DHCP Client List," or "Attached Devices."

1. Find your router's IP (commonly `192.168.1.1` or `192.168.0.1` — check the sticker on the router itself if unsure).
2. Type that into a browser and log in.
3. Look for the connected devices list and find an entry named after your speaker (e.g., "Kitchen-speaker" or "Google-Home-Mini").
4. Note the IP address next to it.

This is a good option if you want a device that keeps the *same* IP over time — most routers let you reserve a static IP for a specific device from this same screen, which saves you from having to update your `.env` file if the address ever changes.

### Option 3: Scan your network from the command line

If you're comfortable with a terminal, you can find Chromecast/Google Home devices directly by scanning for the port they listen on (`8009`):

```bash
# macOS/Linux — requires nmap
nmap -p 8009 --open 192.168.1.0/24
```

Adjust `192.168.1.0/24` to match your actual subnet (it'll usually match your computer's own IP range, just with the last number zeroed out). Any device that responds is almost certainly a Chromecast-protocol device — cross-reference with your router's device list if you have more than one.

## Resuming music after the announcement

If your Google Home is already playing something when a broadcast comes in, the server now tries to pick up where that left off once the announcement finishes, instead of leaving the speaker silent.

Here's what happens behind the scenes on every broadcast:

1. **Before** casting the TTS, it quietly checks what's currently playing on the device (content URL, position, and whether it was actively playing).
2. It casts the announcement as usual.
3. **After** the announcement finishes — detected either from the device's own "finished" signal, or a timer estimated from the message length as a fallback — it reloads whatever was captured in step 1, at roughly the same position.

This all happens in the background after the HTTP response is sent, so your `/api/broadcast` call still returns as soon as the announcement itself starts. Every step involved — capturing what was playing, casting the announcement, and resuming afterward — has its own timeout, so an unresponsive device can't hang the request indefinitely; it just gives up on that step and moves on.

**One request at a time.** Because the resume step keeps working in the background for a few seconds after the announcement starts, the server only allows one broadcast cycle at a time. If you fire a second request before the first one has fully wrapped up (announcement + resume attempt), you'll get back a `409 Conflict` rather than the request hanging — just wait a few seconds and retry.

**The honest caveat:** this works reliably for generic cast media — internet radio streams, direct MP3/audio URLs, anything cast through the standard `DefaultMediaReceiver` app. For **Spotify, YouTube Music, and other subscription streaming apps**, the picture is murkier. Those apps often rely on their own authenticated session data behind the scenes that can't be fully reconstructed from the outside. The server will still *try* to resume them, but if it can't, it fails silently rather than breaking your announcement — you may just need to hit play again on your phone in that case.

## API reference

### `POST /api/broadcast`

**Body:**

```json
{ "message": "Your text here" }
```

**Rules:**
- `message` is required and must be a non-empty string.
- `message` must be under 200 characters (longer announcements should be split into multiple requests).

**Responses:**

| Status | Meaning |
|--------|---------|
| `200`  | Cast started successfully |
| `400`  | Missing/invalid/too-long message |
| `409`  | Another broadcast is still finishing up on the device — retry in a few seconds |
| `502`  | Couldn't reach or cast to the Google Home (bad IP, offline device, network issue) |

## A few things worth knowing

- **Same network only.** This only works if the machine running the server and the Google Home speaker are on the same local network (same Wi-Fi/subnet). It won't work across the internet, and some routers with "client isolation" or guest-network settings will block it even on the same Wi-Fi.
- **No auth.** This is intentionally minimal and meant for local/trusted-network use. If you expose it beyond your home network, put an auth layer in front of it.
- **IP can change.** If your router doesn't reserve a static IP for your speaker, its address can shift over time (usually after a router reboot). If broadcasts suddenly stop working, that's the first thing to check.

## Why not just use the cloud Assistant API?

You could — but that route means registering a project in Google's Actions/Assistant console, handling OAuth, and depending on Google's servers being up and reachable. This approach skips all of that: it's a handful of dependencies, one HTTP route, and it talks directly to the speaker sitting on your shelf. For a personal announcement API, that trade-off felt like the right one.