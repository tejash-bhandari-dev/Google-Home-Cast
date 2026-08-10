/**
 * routes.js
 * Express route handlers for the broadcast API.
 * Handles validation, TTS generation, and coordinating the cast operation.
 */

const express = require('express');
const googleTTS = require('google-tts-api');
const { castAnnouncement } = require('./castUtils');
const config = require('./config');

/**
 * In-flight lock: only one broadcast cycle runs at a time.
 * A second request during another's background resume phase gets 409 Conflict.
 * This prevents device connection thrashing and ensures clean request isolation.
 */
let broadcastInProgress = false;

const router = express.Router();

/**
 * POST /api/broadcast
 * Validates the message, generates TTS audio, and casts it to the device.
 *
 * Request body:
 *   { "message": "Your announcement text" }
 *
 * Responses:
 *   200 - announcement started
 *   400 - missing/invalid/too-long message
 *   409 - another broadcast still in progress
 *   502 - failed to connect or cast to device
 */
router.post('/api/broadcast', async (req, res) => {
  const { message } = req.body || {};

  // Validate message exists and is non-empty
  if (!message || typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({
      error: 'A non-empty "message" string is required.',
    });
  }

  // Validate message length (google-tts-api has limits on single requests)
  if (message.length > config.MAX_MESSAGE_LENGTH) {
    return res.status(400).json({
      error: `"message" must be under ${config.MAX_MESSAGE_LENGTH} characters.`,
    });
  }

  // Check if another broadcast is still in progress (including its background resume)
  if (broadcastInProgress) {
    return res.status(409).json({
      error: 'Another broadcast is still finishing up on the device. Try again in a few seconds.',
    });
  }

  // Lock to prevent concurrent broadcasts
  broadcastInProgress = true;

  // Generate TTS audio URL
  const audioUrl = googleTTS.getAudioUrl(message, config.TTS_OPTIONS);

  // Estimate how long the announcement will take
  const estimatedSeconds = Math.min(
    config.MAX_ANNOUNCEMENT_SECONDS,
    Math.max(config.MIN_ANNOUNCEMENT_SECONDS, message.length * config.SECONDS_PER_CHAR)
  );

  // Initiate the cast operation
  const { started, finished } = castAnnouncement(
    config.GOOGLE_HOME_IP,
    audioUrl,
    estimatedSeconds
  );

  // Release the lock once the *entire* cycle completes
  // (announcement + resume attempt + cleanup), not just when HTTP response is sent.
  // This prevents the second-request race condition that caused the original hang.
  finished.then(() => {
    broadcastInProgress = false;
  });

  // Wait for the announcement to start (not the full cycle)
  // so the HTTP response returns quickly, while resume happens in the background
  try {
    await started;
    return res.status(200).json({
      success: true,
      message: 'Broadcast started.',
    });
  } catch (err) {
    console.error('Broadcast failed:', err.message);
    return res.status(502).json({
      error: 'Failed to cast message to Google Home.',
      details: err.message,
    });
  }
});

module.exports = router;
