// Startup file for Node.js hosting (cPanel "Setup Node.js App", Hostinger hPanel, Passenger, PM2...).
// It stays CommonJS so every host can load it, then starts the ES-module server.
import('./server.mjs').catch((err) => {
  console.error('Failed to start Video Studio:', err);
  process.exit(1);
});
