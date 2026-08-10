/**
 * config.js
 * Centralized configuration and constants for the broadcast server.
 * All timeouts, limits, and environment variables are defined here.
 */

require('dotenv').config();

const GOOGLE_HOME_IP = process.env.GOOGLE_HOME_IP;
const PORT = process.env.PORT || 3000;

/**
 * Message validation
 */
const MAX_MESSAGE_LENGTH = 200;

/**
 * Speech-to-duration estimation
 * Used to calculate how long to wait for an announcement to finish playing.
 * ~0.09 seconds per character is a reasonable average for TTS at normal speed.
 */
const SECONDS_PER_CHAR = 0.09;
const MIN_ANNOUNCEMENT_SECONDS = 3;
const MAX_ANNOUNCEMENT_SECONDS = 30;
const BUFFER_PADDING_SECONDS = 2; // extra cushion for device buffering

/**
 * Cast protocol timeouts
 * Every interaction with the Google Home device is bounded by an explicit timeout.
 * The underlying castv2-client library has NO built-in timeout, so callbacks
 * can hang forever if the device stays silent. These ensure the API never blocks.
 */
const CONNECT_TIMEOUT_MS = 10000;   // initial device connection
const START_TIMEOUT_MS = 15000;     // capture-playback + launch + load
const CAPTURE_TIMEOUT_MS = 4000;    // reading what's currently playing
const RESUME_TIMEOUT_MS = 8000;     // reloading previous media

/**
 * TTS options
 * Google Translate's free TTS API (no auth required).
 */
const TTS_OPTIONS = {
  lang: 'en',
  slow: false,
  host: 'https://translate.google.com',
};

// Validate required config
if (!GOOGLE_HOME_IP) {
  console.error('Missing required GOOGLE_HOME_IP environment variable. Check your .env file.');
  process.exit(1);
}

module.exports = {
  GOOGLE_HOME_IP,
  PORT,
  MAX_MESSAGE_LENGTH,
  SECONDS_PER_CHAR,
  MIN_ANNOUNCEMENT_SECONDS,
  MAX_ANNOUNCEMENT_SECONDS,
  BUFFER_PADDING_SECONDS,
  CONNECT_TIMEOUT_MS,
  START_TIMEOUT_MS,
  CAPTURE_TIMEOUT_MS,
  RESUME_TIMEOUT_MS,
  TTS_OPTIONS,
};
