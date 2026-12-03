// Starts the API and UI. The app itself is built in lib/app.js.
const PORT = process.env.PORT || 4006;
const { createApp } = require('./lib/app');

createApp().listen(PORT, () => console.log(`Letter approval agent at http://localhost:${PORT}`));
