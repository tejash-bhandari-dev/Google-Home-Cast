# GH Broadcast

HTTP API for text-to-speech announcements on Google Home speakers.

## Quick Start

```bash
npm install
# Edit .env: set GOOGLE_HOME_IP=<your-speaker-ip>
npm start
```

## Usage

```powershell
# PowerShell
Invoke-RestMethod -Uri http://localhost:3000/api/broadcast -Method Post `
  -ContentType "application/json" `
  -Body '{"message": "Your text here"}'
```

## What It Does

- Accepts text via `/api/broadcast` POST endpoint
- Converts to speech via google-tts-api (free, no auth)
- Casts audio to device via castv2-client (local network only)
- Resumes whatever was playing before the announcement
- All Cast protocol calls are timeout-bounded (no infinite hangs)

## Module Structure

| File | Purpose |
|------|---------|
| `server.js` | Express setup, entry point |
| `routes.js` | `/api/broadcast` endpoint, validation, locking |
| `castUtils.js` | Cast protocol: capture, announce, resume |
| `config.js` | Constants, env vars, timeout bounds |

## API

**POST `/api/broadcast`**

Body: `{"message": "text"}`  
Limits: 1–200 characters, one broadcast at a time

Responses:
- `200` — playing
- `400` — bad message (missing, empty, >200 chars)
- `409` — another broadcast in progress
- `502` — device unreachable/failed to cast

## Notes

- **Same network only** — speaker must be on same Wi-Fi/LAN
- **Resume best-effort** — works for generic streams; Spotify/YouTube Music may not resume properly
- **Lock behavior** — 2nd request within ~5–10s gets 409; wait a few seconds then retry
- **Find your IP** — Google Home app > speaker > settings > Device info > IP address

## Environment

```env
GOOGLE_HOME_IP=192.168.1.50    # required
PORT=3000                       # optional
```
