/**
 * server.js
 * Main application entry point.
 * Sets up Express, loads routes, and starts the server.
 */

const express = require('express');
const routes = require('./routes');
const config = require('./config');

const app = express();
app.use(express.json());
app.use(routes);

app.listen(config.PORT, () => {
  console.log(`gh-broadcast server listening on port ${config.PORT}`);
  console.log(`Target Google Home: ${config.GOOGLE_HOME_IP}`);
});
