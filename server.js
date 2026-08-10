require('dotenv').config();

const express = require('express');
const googleTTS = require('google-tts-api');
const { Client, DefaultMediaReceiver } = require('castv2-client');

const GOOGLE_HOME_IP = process.env.GOOGLE_HOME_IP;
const PORT = process.env.PORT || 3000;
const MAX_MESSAGE_LENGTH = 200;

if (!GOOGLE_HOME_IP) {
  console.error('Missing required GOOGLE_HOME_IP environment variable. Check your .env file.');
  process.exit(1);
}

const app = express();
app.use(express.json());

/**
 * Casts a media URL to the configured Google Home device using the
 * DefaultMediaReceiver app. Resolves when playback has started, rejects on
 * any connection/launch/load error.
 */
function castToGoogleHome(host, audioUrl) {
  return new Promise((resolve, reject) => {
    const client = new Client();

    // Make sure a slow/unreachable device can't hang the request forever.
    const connectTimeout = setTimeout(() => {
      client.close();
      reject(new Error('Timed out connecting to the Google Home device.'));
    }, 10000);

    client.on('error', (err) => {
      clearTimeout(connectTimeout);
      client.close();
      reject(new Error(`Chromecast client error: ${err.message}`));
    });

    client.connect(host, () => {
      clearTimeout(connectTimeout);

      client.launch(DefaultMediaReceiver, (err, player) => {
        if (err) {
          client.close();
          return reject(new Error(`Failed to launch media receiver: ${err.message}`));
        }

        const media = {
          contentId: audioUrl,
          contentType: 'audio/mp3',
          streamType: 'BUFFERED',
        };

        player.load(media, { autoplay: true }, (err, status) => {
          if (err) {
            client.close();
            return reject(new Error(`Failed to load media: ${err.message}`));
          }

          resolve(status);

          // Close the connection shortly after playback starts; we don't
          // need to keep it open for a one-shot announcement.
          setTimeout(() => client.close(), 5000);
        });
      });
    });
  });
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

  try {
    const audioUrl = googleTTS.getAudioUrl(message, {
      lang: 'en',
      slow: false,
      host: 'https://translate.google.com',
    });

    await castToGoogleHome(GOOGLE_HOME_IP, audioUrl);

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
