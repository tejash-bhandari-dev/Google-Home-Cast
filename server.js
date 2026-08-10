require('dotenv').config();

const express = require('express');
const googleTTS = require('google-tts-api');
const { Client, DefaultMediaReceiver } = require('castv2-client');

const GOOGLE_HOME_IP = process.env.GOOGLE_HOME_IP;
const PORT = process.env.PORT || 3000;
const MAX_MESSAGE_LENGTH = 200;

// Roughly how many seconds of speech per character, used as a fallback
// timer in case the device never reports the announcement as finished.
const SECONDS_PER_CHAR = 0.09;
const MIN_ANNOUNCEMENT_SECONDS = 3;
const MAX_ANNOUNCEMENT_SECONDS = 30;
// Extra cushion added on top of the estimate to account for the device
// buffering/fetching the MP3 before playback actually starts.
const BUFFER_PADDING_SECONDS = 2;

// Every Cast protocol call in this app is bounded by an explicit timeout.
// The underlying castv2-client request/response mechanism has NO timeout
// of its own — if the device never replies, the callback never fires. Left
// unguarded, that hangs the whole request indefinitely, which is exactly
// what happened when this app tried to read "what's currently playing"
// without a timeout around it.
const CONNECT_TIMEOUT_MS = 10000; // establishing the initial connection
const START_TIMEOUT_MS = 15000;   // capture-previous-playback + launch + load, once connected
const CAPTURE_TIMEOUT_MS = 4000;  // best-effort: reading what's currently playing
const RESUME_TIMEOUT_MS = 8000;   // best-effort: reloading what was playing before

if (!GOOGLE_HOME_IP) {
  console.error('Missing required GOOGLE_HOME_IP environment variable. Check your .env file.');
  process.exit(1);
}

const app = express();
app.use(express.json());

// Simple in-flight lock. Only one broadcast/resume cycle runs at a time —
// a second request that arrives before the first one has fully finished
// (including its background resume step) gets a clear 409 instead of
// racing the first one for the same device connection.
let broadcastInProgress = false;

/**
 * Reads whatever the device is currently doing (if anything) so we can try
 * to resume it after the announcement. Best-effort and time-boxed: if the
 * device doesn't respond within CAPTURE_TIMEOUT_MS, this gives up quietly
 * and resolves with null rather than hanging the whole request.
 */
function getCurrentPlayback(client) {
  const attempt = new Promise((resolve) => {
    client.getSessions((err, sessions) => {
      if (err || !sessions || !sessions.length) return resolve(null);

      const session = sessions[0];

      client.join(session, DefaultMediaReceiver, (err, player) => {
        if (err || !player) return resolve(null);

        player.getStatus((err, status) => {
          player.close();

          if (err || !status || !status.media || !status.media.contentId) {
            return resolve(null);
          }

          resolve({
            contentId: status.media.contentId,
            contentType: status.media.contentType,
            streamType: status.media.streamType || 'BUFFERED',
            currentTime: status.currentTime || 0,
            wasPlaying: status.playerState === 'PLAYING',
          });
        });
      });
    });
  });

  const timeout = new Promise((resolve) => {
    setTimeout(() => resolve(null), CAPTURE_TIMEOUT_MS);
  });

  return Promise.race([attempt, timeout]);
}

/**
 * Re-loads previously captured media at roughly the point it left off.
 * Best-effort and time-boxed, same as above: some apps (Spotify, YouTube
 * Music, etc.) use session data that can't be reconstructed this way, and
 * a silent/unresponsive device shouldn't block cleanup. Failures are
 * logged (since this runs in the background, after the HTTP response has
 * already gone out) but never thrown.
 */
function resumePlayback(client, previous) {
  if (!previous || !previous.wasPlaying) return Promise.resolve();

  const attempt = new Promise((resolve) => {
    client.launch(DefaultMediaReceiver, (err, player) => {
      if (err) {
        console.error('Resume: failed to launch media receiver —', err.message);
        return resolve();
      }

      const media = {
        contentId: previous.contentId,
        contentType: previous.contentType,
        streamType: previous.streamType,
      };

      player.load(
        media,
        { autoplay: true, currentTime: previous.currentTime },
        (err) => {
          if (err) {
            console.error('Resume: failed to reload previous media —', err.message);
          }
          resolve();
        }
      );
    });
  });

  const timeout = new Promise((resolve) => {
    setTimeout(() => {
      console.error(`Resume: gave up after ${RESUME_TIMEOUT_MS}ms with no response from the device.`);
      resolve();
    }, RESUME_TIMEOUT_MS);
  });

  return Promise.race([attempt, timeout]);
}

/**
 * Casts the TTS audio to the device, waits for it to finish (or times out
 * as a fallback), then tries to resume whatever was playing before.
 *
 * Returns two promises:
 *  - `started`  resolves once the announcement begins playing (or rejects
 *               on a connection/launch/load failure). The HTTP handler
 *               awaits only this one, so the response returns quickly.
 *  - `finished` resolves once the entire cycle — announcement, wait,
 *               resume attempt, and connection close — is complete. Used
 *               solely to release the in-flight lock; it always resolves,
 *               never rejects, since a failed resume shouldn't surface as
 *               an HTTP error for an announcement that already played.
 */
function castAnnouncement(host, audioUrl, estimatedSeconds) {
  let startSettled = false;
  let finishSettled = false;
  let resolveStarted, rejectStarted, resolveFinished;

  const started = new Promise((resolve, reject) => {
    resolveStarted = resolve;
    rejectStarted = reject;
  });

  const finished = new Promise((resolve) => {
    resolveFinished = resolve;
  });

  function settleStart(err, value) {
    if (startSettled) return;
    startSettled = true;
    if (err) rejectStarted(err);
    else resolveStarted(value);
  }

  function settleFinish() {
    if (finishSettled) return;
    finishSettled = true;
    resolveFinished();
  }

  const client = new Client();
  let startTimeout;

  const connectTimeout = setTimeout(() => {
    client.close();
    settleStart(new Error('Timed out connecting to the Google Home device.'));
    settleFinish();
  }, CONNECT_TIMEOUT_MS);

  client.on('error', (err) => {
    clearTimeout(connectTimeout);
    clearTimeout(startTimeout);
    client.close();
    settleStart(new Error(`Chromecast client error: ${err.message}`));
    settleFinish();
  });

  client.connect(host, async () => {
    clearTimeout(connectTimeout);

    // Independent deadline for the rest of the "get it playing" phase, so
    // a hang here (e.g. launch/load never responding) can't block forever
    // even though the initial connection succeeded.
    startTimeout = setTimeout(() => {
      client.close();
      settleStart(new Error('Timed out starting the announcement.'));
      settleFinish();
    }, START_TIMEOUT_MS);

    const previous = await getCurrentPlayback(client);

    client.launch(DefaultMediaReceiver, (err, player) => {
      if (err) {
        clearTimeout(startTimeout);
        client.close();
        settleStart(new Error(`Failed to launch media receiver: ${err.message}`));
        settleFinish();
        return;
      }

      const media = {
        contentId: audioUrl,
        contentType: 'audio/mp3',
        streamType: 'BUFFERED',
      };

      player.load(media, { autoplay: true }, (err, status) => {
        if (err) {
          clearTimeout(startTimeout);
          client.close();
          settleStart(new Error(`Failed to load media: ${err.message}`));
          settleFinish();
          return;
        }

        clearTimeout(startTimeout);
        settleStart(null, status);

        let resumeTriggered = false;

        const onStatus = (s) => {
          if (s.playerState === 'IDLE' && s.idleReason === 'FINISHED') {
            finishAndResume();
          }
        };

        const finishAndResume = async () => {
          if (resumeTriggered) return;
          resumeTriggered = true;
          player.removeListener('status', onStatus);

          try {
            await resumePlayback(client, previous);
          } catch (err) {
            console.error('Resume step failed unexpectedly:', err.message);
          }

          client.close();
          settleFinish();
        };

        // Prefer the real "finished" event from the device...
        player.on('status', onStatus);

        // ...but fall back to an estimated timer (padded for buffering) in
        // case that event never arrives.
        const waitMs = (estimatedSeconds + BUFFER_PADDING_SECONDS) * 1000;
        setTimeout(finishAndResume, waitMs);
      });
    });
  });

  return { started, finished };
}

app.post('/api/broadcast', async (req, res) => {
  const { message } = req.body || {};

  if (!message || typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'A non-empty "message" string is required.' });
  }

  if (message.length > MAX_MESSAGE_LENGTH) {
    return res.status(400).json({
      error: `"message" must be under ${MAX_MESSAGE_LENGTH} characters.`,
    });
  }

  if (broadcastInProgress) {
    return res.status(409).json({
      error: 'Another broadcast is still finishing up on the device. Try again in a few seconds.',
    });
  }

  broadcastInProgress = true;

  const audioUrl = googleTTS.getAudioUrl(message, {
    lang: 'en',
    slow: false,
    host: 'https://translate.google.com',
  });

  const estimatedSeconds = Math.min(
    MAX_ANNOUNCEMENT_SECONDS,
    Math.max(MIN_ANNOUNCEMENT_SECONDS, message.length * SECONDS_PER_CHAR)
  );

  const { started, finished } = castAnnouncement(GOOGLE_HOME_IP, audioUrl, estimatedSeconds);

  // Release the lock only once the *entire* cycle — announcement, wait,
  // resume attempt, connection close — is done, not just when the HTTP
  // response is sent. This is what actually prevents the race that caused
  // a second rapid request to hang.
  finished.then(() => {
    broadcastInProgress = false;
  });

  try {
    await started;
    return res.status(200).json({ success: true, message: 'Broadcast started.' });
  } catch (err) {
    console.error('Broadcast failed:', err.message);
    return res.status(502).json({ error: 'Failed to cast message to Google Home.', details: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`gh-broadcast server listening on port ${PORT}`);
  console.log(`Target Google Home: ${GOOGLE_HOME_IP}`);
});