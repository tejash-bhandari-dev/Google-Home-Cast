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
| `502`  | Couldn't reach or cast to the Google Home (bad IP, offline device, network issue) |

## A few things worth knowing

- **Same network only.** This only works if the machine running the server and the Google Home speaker are on the same local network (same Wi-Fi/subnet). It won't work across the internet, and some routers with "client isolation" or guest-network settings will block it even on the same Wi-Fi.
- **No auth.** This is intentionally minimal and meant for local/trusted-network use. If you expose it beyond your home network, put an auth layer in front of it.
- **IP can change.** If your router doesn't reserve a static IP for your speaker, its address can shift over time (usually after a router reboot). If broadcasts suddenly stop working, that's the first thing to check.

## Why not just use the cloud Assistant API?

You could — but that route means registering a project in Google's Actions/Assistant console, handling OAuth, and depending on Google's servers being up and reachable. This approach skips all of that: it's a handful of dependencies, one HTTP route, and it talks directly to the speaker sitting on your shelf. For a personal announcement API, that trade-off felt like the right one.
