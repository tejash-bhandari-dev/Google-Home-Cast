/**
 * castUtils.js
 * Low-level Cast protocol operations: capture, resume, and broadcast.
 * Every function is time-boxed to prevent hangs from unresponsive devices.
 */

const { Client, DefaultMediaReceiver } = require('castv2-client');
const config = require('./config');

/**
 * Captures whatever media is currently playing on the device.
 * Used to resume it after the announcement finishes.
 *
 * Best-effort, bounded by CAPTURE_TIMEOUT_MS:
 * - If nothing is playing, returns null.
 * - If the device doesn't respond within the timeout, returns null silently.
 * - If the current media has no contentId (shouldn't happen), returns null.
 *
 * @param {Client} client - Connected Cast client
 * @returns {Promise<Object|null>} Playback snapshot or null if unavailable
 */
async function getCurrentPlayback(client) {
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

  // Race the attempt against the timeout; whichever finishes first wins.
  const timeout = new Promise((resolve) => {
    setTimeout(() => resolve(null), config.CAPTURE_TIMEOUT_MS);
  });

  return Promise.race([attempt, timeout]);
}

/**
 * Reloads previously captured media at roughly where it left off.
 * Fires in the background after the announcement plays.
 *
 * Best-effort, bounded by RESUME_TIMEOUT_MS:
 * - If no previous media, resolves immediately.
 * - If the device doesn't respond, logs the error but doesn't throw.
 * - Some apps (Spotify, YouTube Music) can't be resumed this way;
 *   their failures are logged and ignored.
 *
 * @param {Client} client - Connected Cast client
 * @param {Object|null} previous - Captured playback from before the announcement
 * @returns {Promise<void>} Always resolves; never rejects
 */
async function resumePlayback(client, previous) {
  if (!previous || !previous.wasPlaying) return;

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
      console.error(`Resume: gave up after ${config.RESUME_TIMEOUT_MS}ms with no response from the device.`);
      resolve();
    }, config.RESUME_TIMEOUT_MS);
  });

  return Promise.race([attempt, timeout]);
}

/**
 * Casts a TTS announcement to the device and attempts to resume previous media.
 *
 * Returns two promises:
 *  - `started` - resolves once the announcement begins playing (or rejects on error).
 *                The HTTP handler awaits only this, so the response returns quickly.
 *  - `finished` - resolves once the entire cycle completes (announcement, resume, cleanup).
 *                 Never rejects; used solely to release the broadcast in-flight lock.
 *
 * @param {string} host - Google Home IP address
 * @param {string} audioUrl - TTS audio URL from google-tts-api
 * @param {number} estimatedSeconds - Estimated duration of the announcement
 * @returns {Object} { started: Promise, finished: Promise }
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

  // Timeout for the initial connection handshake
  const connectTimeout = setTimeout(() => {
    client.close();
    settleStart(new Error('Timed out connecting to the Google Home device.'));
    settleFinish();
  }, config.CONNECT_TIMEOUT_MS);

  // If the underlying Cast protocol throws an error, propagate it
  client.on('error', (err) => {
    clearTimeout(connectTimeout);
    clearTimeout(startTimeout);
    client.close();
    settleStart(new Error(`Chromecast client error: ${err.message}`));
    settleFinish();
  });

  client.connect(host, async () => {
    clearTimeout(connectTimeout);

    // Separate deadline for the "get it playing" phase: capture, launch, load.
    // Without this, a hang here would block forever even though the connection succeeded.
    startTimeout = setTimeout(() => {
      client.close();
      settleStart(new Error('Timed out starting the announcement.'));
      settleFinish();
    }, config.START_TIMEOUT_MS);

    // Snapshot what's playing before we take over the device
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
        // The announcement has started; HTTP response can go out now
        settleStart(null, status);

        let resumeTriggered = false;

        const onStatus = (s) => {
          // Wait for the device to report the announcement is finished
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

        // Listen for the device's "finished playing" event
        player.on('status', onStatus);

        // Fallback: if the device never reports "finished", use an estimated timer
        // (padded to account for buffering delays)
        const waitMs = (estimatedSeconds + config.BUFFER_PADDING_SECONDS) * 1000;
        setTimeout(finishAndResume, waitMs);
      });
    });
  });

  return { started, finished };
}

module.exports = {
  getCurrentPlayback,
  resumePlayback,
  castAnnouncement,
};
